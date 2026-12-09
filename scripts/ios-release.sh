#!/bin/sh
# Ships the iPhone app of a Doklin release to TestFlight, from a Mac:
#
#   scripts/ios-release.sh              the latest release on GitHub
#   scripts/ios-release.sh v0.1.205     that release
#   scripts/ios-release.sh --no-upload  archive and export the .ipa, upload nothing
#
# A release is cut on GitHub (release.yml, Run workflow), which builds every
# other app. The iPhone's archive is signed with the account Xcode is signed
# in to, so it is built here: the release's tag, checked out into a worktree
# of its own (what is open in this checkout is left alone), archived and sent
# to App Store Connect. Xcode gives it the next build number. docs/ios.md,
# *TestFlight*, has what the account needs.
#
# Needs Xcode 26 signed in to the team, rustup with aarch64-apple-ios, node
# and pnpm.
set -eu

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
REPO="boat-builder/doklin"
UPLOAD=1
TAG=""
for arg in "$@"; do
  case "$arg" in
    --no-upload) UPLOAD=0 ;;
    v[0-9]*) TAG="$arg" ;;
    *) echo "usage: scripts/ios-release.sh [vX.Y.Z] [--no-upload]" >&2; exit 2 ;;
  esac
done

for tool in xcodebuild git node pnpm rustup curl; do
  command -v "$tool" >/dev/null 2>&1 || { echo "error: $tool is not installed, and the iPhone app cannot be built without it." >&2; exit 1; }
done
rustup target list --installed | grep -qx aarch64-apple-ios ||
  { echo "error: Rust cannot build for the iPhone yet. Run: rustup target add aarch64-apple-ios" >&2; exit 1; }

# Only a release that GitHub has published: it is published once all its
# assets are, so a tag still being built is never shipped to phones.
release_json() {
  curl -fsSL -H "Accept: application/vnd.github+json" "https://api.github.com/repos/$REPO/releases/$1" ||
    { echo "error: GitHub has no published release ${TAG:-at all} for $REPO." >&2; exit 1; }
}
if [ -z "$TAG" ]; then
  TAG="$(release_json latest | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).tag_name))')"
else
  release_json "tags/$TAG" >/dev/null
fi
echo "Shipping the iPhone app of $TAG"

git -C "$ROOT" fetch --quiet origin "refs/tags/$TAG:refs/tags/$TAG"
WORK="${TMPDIR:-/tmp}/doklin-ios-release-$TAG"
OUT="$WORK.out"
rm -rf "$OUT"
git -C "$ROOT" worktree remove --force "$WORK" 2>/dev/null || rm -rf "$WORK"
git -C "$ROOT" worktree add --quiet --detach "$WORK" "$TAG"
cleanup() { git -C "$ROOT" worktree remove --force "$WORK" 2>/dev/null || true; }
trap cleanup EXIT

# The app's build phases build the engine (scripts/ios-engine.sh) and the
# note editor from src/ (scripts/ios-editor.sh), which needs the frontend's
# dependencies.
(cd "$WORK" && pnpm install --frozen-lockfile)

PROJECT="$WORK/ios/Doklin.xcodeproj"
TEAM="$(sed -n 's/.*DEVELOPMENT_TEAM = \([A-Z0-9]*\);/\1/p' "$PROJECT/project.pbxproj" | sort -u)"
case "$TEAM" in
  "" | *[!A-Z0-9]*) echo "error: ios/Doklin.xcodeproj does not name one DEVELOPMENT_TEAM." >&2; exit 1 ;;
esac

mkdir -p "$OUT"
xcodebuild archive \
  -project "$PROJECT" \
  -scheme Doklin \
  -configuration Release \
  -destination 'generic/platform=iOS' \
  -archivePath "$OUT/Doklin.xcarchive" \
  -allowProvisioningUpdates

if [ "$UPLOAD" = 1 ]; then DESTINATION=upload; else DESTINATION=export; fi
cat > "$OUT/ExportOptions.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>method</key><string>app-store-connect</string>
  <key>destination</key><string>$DESTINATION</string>
  <key>teamID</key><string>$TEAM</string>
  <key>signingStyle</key><string>automatic</string>
  <key>manageAppVersionAndBuildNumber</key><true/>
</dict>
</plist>
PLIST

xcodebuild -exportArchive \
  -archivePath "$OUT/Doklin.xcarchive" \
  -exportOptionsPlist "$OUT/ExportOptions.plist" \
  -exportPath "$OUT/export" \
  -allowProvisioningUpdates

if [ "$UPLOAD" = 1 ]; then
  echo "The iPhone app of $TAG is uploaded. It shows in TestFlight once App Store Connect has processed it."
else
  echo "The iPhone app of $TAG is archived and exported to $OUT/export, and nothing was uploaded."
fi
