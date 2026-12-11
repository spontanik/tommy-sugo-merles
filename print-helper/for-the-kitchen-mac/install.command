#!/bin/bash
# Sets up the kitchen print helper on this Mac: copies it into your Library, starts it now, and starts it again every
# time you log in. Double-click to run. Run it again any time to update the helper or its settings.
set -e
cd "$(dirname "$0")"

DEST="$HOME/Library/Application Support/mmmunch-kitchen-printer"
PLIST="$HOME/Library/LaunchAgents/com.mmmunch.kitchen-printer.plist"
LOGS="$HOME/Library/Logs/mmmunch-kitchen-printer.log"

if [ ! -f config.json ]; then
  echo "config.json is missing from this folder. It holds the helper's secret key: ask for a fresh copy."
  read -n 1 -s -r -p "Press any key to close."; exit 1
fi
if ! /usr/bin/ruby -e 'exit 0' 2>/dev/null; then
  echo "This Mac has no Ruby, which the helper needs."
  read -n 1 -s -r -p "Press any key to close."; exit 1
fi

mkdir -p "$DEST" "$HOME/Library/LaunchAgents"
cp kitchen-printer.rb "$DEST/"
cp config.json "$DEST/"
chmod 700 "$DEST"
chmod 600 "$DEST/config.json"
chmod 755 "$DEST/kitchen-printer.rb"

cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.mmmunch.kitchen-printer</string>
  <key>ProgramArguments</key>
  <array>
    <string>/usr/bin/ruby</string>
    <string>$DEST/kitchen-printer.rb</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict><key>LANG</key><string>en_US.UTF-8</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>StandardOutPath</key><string>$LOGS</string>
  <key>StandardErrorPath</key><string>$LOGS</string>
</dict>
</plist>
EOF

launchctl unload "$PLIST" 2>/dev/null || true
launchctl load -w "$PLIST"
sleep 3
echo
echo "The kitchen print helper is running and will start again whenever you log in."
echo
echo "Latest from its log:"
tail -n 5 "$LOGS" 2>/dev/null || true
echo
echo "Keep this Mac awake while the kitchen is open: System Preferences > Battery (or Energy Saver)."
echo "You can delete this folder now."
read -n 1 -s -r -p "Press any key to close."
