#!/bin/sh
# After a Bash command that opened a pull request (`gh pr create`), tell the
# agent what the `mandatory` label does and that only the user decides it.
# Every other command passes through with nothing said. The release reads
# the label when a release is cut, so adding it any time before then is in time.

jq -r '.tool_input.command // empty' | grep -q 'gh pr create' || exit 0

jq -n --arg context "This repository cuts a release by hand, shipping every PR merged since the last one. A PR labelled \`mandatory\` makes that release's worker turn away every older Mac app and \`doklin\`, on each domain whose admin updates to that worker. Add the label (\`gh pr edit <number> --add-label mandatory\`) only when the user asks for it. If this change leaves older apps or \`doklin\` unable to work with the new worker, ask the user whether its release should be mandatory." \
  '{hookSpecificOutput: {hookEventName: "PostToolUse", additionalContext: $context}}'
