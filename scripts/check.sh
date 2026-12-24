#!/bin/bash
# One command that says if the project is healthy. Run by the Claude stop hook.
set -e
cd "$(dirname "$0")/.."
npm test
