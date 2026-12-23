#!/bin/bash
set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
STATUSLINE="$REPO_DIR/mods/company-agents/claude-statusline.sh"

echo "=== Running statusline tests on $STATUSLINE ==="

# Mock hc binary to capture label calls
MOCK_DIR=$(mktemp -d)
trap 'rm -rf -- "$MOCK_DIR"' EXIT
MOCK_BIN="$MOCK_DIR/bin"
mkdir -p "$MOCK_BIN"

cat << 'EOF' > "$MOCK_BIN/hc"
#!/bin/sh
if [ "$1" = "label" ]; then
  shift
  term="$1"
  shift
  for arg in "$@"; do
    case "$arg" in
      *=*) ;;
      *)
        echo "error: invalid value '$arg' for '<K=V>...': expected key=value, got \"$arg\"" >&2
        exit 2
        ;;
    esac
  done
  if [ -n "${MOCK_HC_DELAY:-}" ]; then
    sleep "$MOCK_HC_DELAY"
  fi
  echo "hc label $term $@" >> "$MOCK_HC_LOG"
fi
exit 0
EOF
chmod +x "$MOCK_BIN/hc"

export PATH="$MOCK_BIN:$PATH"
export HC_TERMINAL_ID="test_t99"
FAILURES=0
CASE_NUMBER=0

test_case() {
  local name="$1"
  local input="$2"
  local expected_out_regex="$3"
  local expected_label_regex="$4"

  # An earlier background call may still be running; never reuse its log.
  CASE_NUMBER=$((CASE_NUMBER + 1))
  export MOCK_HC_LOG="$MOCK_DIR/case-$CASE_NUMBER.log"
  local output
  output=$(printf '%s' "$input" | "$STATUSLINE")

  if ! echo "$output" | grep -qE "$expected_out_regex"; then
    echo "FAIL: $name - Output mismatch"
    echo "  Expected regex: $expected_out_regex"
    echo "  Actual output:  $output"
    FAILURES=$((FAILURES + 1))
    return
  fi

  # Wait for the asynchronous label call, but never indefinitely.
  if [ -n "$expected_label_regex" ]; then
    local attempt labels=""
    for ((attempt = 0; attempt <= 30; attempt++)); do
      [ ! -f "$MOCK_HC_LOG" ] || labels=$(cat "$MOCK_HC_LOG")
      if printf '%s\n' "$labels" | grep -qE -- "$expected_label_regex"; then
        echo "PASS: $name"
        return
      fi
      if [ "$attempt" -lt 30 ]; then
        sleep 0.1
      fi
    done
    echo "FAIL: $name - Label mismatch"
    echo "  Expected label regex: $expected_label_regex"
    echo "  Actual labels:        $labels"
    FAILURES=$((FAILURES + 1))
    return
  fi

  echo "PASS: $name"
}

# Test 1: Claude Code format
CLAUDE_JSON='{"model":{"id":"claude-3-7-sonnet","display_name":"Claude 3.7 Sonnet"},"context_window":{"used_percentage":42.4},"rate_limits":{"five_hour":{"used_percentage":25}},"effort":{"level":"high"}}'
# Deliberately delay this synthetic call past the old 100 ms wait.
MOCK_HC_DELAY=0.35 test_case "Claude Code JSON" "$CLAUDE_JSON" \
  "Claude 3.7 Sonnet · 42% context · 75% 5h left" \
  "agent\.context=42.*agent\.model=Claude 3\.7 Sonnet.*agent\.quota=75"

# Test 2: Antigravity format (Gemini quota)
AGY_JSON='{"model":{"id":"Gemini 3.8 Flash (High)","display_name":"Gemini 3.8 Flash (High)"},"context_window":{"used_percentage":7.045},"quota":{"gemini-5h":{"remaining_fraction":0.959}}}'
test_case "Antigravity JSON (gemini-5h)" "$AGY_JSON" \
  "Gemini 3.8 Flash \(High\) · 7% context · 96% 5h left" \
  "agent\.context=7.*agent\.model=Gemini 3\.8 Flash \(High\).*agent\.quota=96"

# Test 3: Antigravity format (3p quota fallback)
AGY_3P_JSON='{"model":{"id":"Gemini 3.8 Pro","display_name":"Gemini 3.8 Pro"},"context_window":{"used_percentage":15.0},"quota":{"3p-5h":{"remaining_fraction":0.80}}}'
test_case "Antigravity JSON (3p-5h)" "$AGY_3P_JSON" \
  "Gemini 3.8 Pro · 15% context · 80% 5h left" \
  "agent\.context=15.*agent\.model=Gemini 3\.8 Pro.*agent\.quota=80"

# Test 4: Empty / malformed JSON
test_case "Empty JSON" "{}" \
  "^$" \
  ""

# Test 5: Claude Code with string model and effort level
CLAUDE_STR_MODEL='{"model":"opus","context_window":{"used_percentage":25},"rate_limits":{"five_hour":{"used_percentage":10}},"effort":{"level":"high"}}'
test_case "Claude Code String Model" "$CLAUDE_STR_MODEL" \
  "opus · 25% context · 90% 5h left" \
  "agent\.context=25.*agent\.model=opus.*agent\.effort=high"

# Test 6: Live Claude Code payload (null used_percentage, space in model name, rate limits)
CLAUDE_LIVE_JSON='{"session_id":"fixture-claude","effort":{"level":"high"},"model":{"id":"claude-opus-5-5","display_name":"Opus 5.5"},"context_window":{"total_input_tokens":0,"total_output_tokens":0,"context_window_size":1000000,"current_usage":null,"used_percentage":null,"remaining_percentage":null},"rate_limits":{"five_hour":{"used_percentage":0,"resets_at":1794909600}}}'
test_case "Claude Code Live Payload (Opus 5.5 + null context)" "$CLAUDE_LIVE_JSON" \
  "Opus 5\.5 · 0% context · 100% 5h left" \
  "agent\.context=0.*claude\.context=0.*agent\.model=Opus 5\.5.*claude\.model=Opus 5\.5.*agent\.quota=100.*agent\.effort=high"

# Test 7: Live Antigravity payload (Gemini 3.8 Flash (High) with parenthesized effort)
AGY_LIVE_JSON='{"conversation_id":"fixture-antigravity","model":{"id":"Gemini 3.8 Flash (High)","display_name":"Gemini 3.8 Flash (High)","effort":"high"},"context_window":{"total_input_tokens":44922,"total_output_tokens":335298,"context_window_size":1048576,"used_percentage":4.284095764160156},"quota":{"gemini-5h":{"remaining_fraction":0.70575684}}}'
test_case "Antigravity Live Payload (Gemini 3.8 Flash (High))" "$AGY_LIVE_JSON" \
  "Gemini 3\.8 Flash \(High\) · 4% context · 71% 5h left" \
  "agent\.context=4.*agy\.context=4.*agent\.model=Gemini 3\.8 Flash \(High\).*agy\.model=Gemini 3\.8 Flash \(High\).*agent\.quota=71.*agent\.effort=high"

if [ "$FAILURES" -eq 0 ]; then
  echo "All statusline tests passed!"
  exit 0
else
  echo "$FAILURES statusline test(s) failed."
  exit 1
fi
