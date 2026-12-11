# Kitchen print helper

The receipt printer in the kitchen (192.168.8.27, ESC/POS on port 9100) prints a ticket when an order is accepted
(Uber Eats) or started (everything else), and whenever someone presses **Print** or **Print again** on a card.

- **Android kitchen app:** prints straight to the printer (`android/…/PrinterBridge.java`).
- **Any browser** (the kitchen Mac's Safari, an iPad, a phone): a web page can't reach a printer, so the kitchen page
  puts the ticket in the `print_jobs` table. The helper on the kitchen Mac collects it within a few seconds, prints it
  and reports back. If it hasn't printed after about 25 seconds, the kitchen screen says so.

The helper (`for-the-kitchen-mac/kitchen-printer.rb`) uses the Ruby that comes with macOS, so nothing needs
installing. It logs in with its own secret key in `config.json`, which only lets it collect tickets and say how they
went. `config.json` is kept out of git; the database holds only the key's SHA-256 (`print_helper`).

## Setting up the kitchen Mac

1. Copy the `for-the-kitchen-mac` folder to the kitchen Mac (AirDrop or a USB stick), including `config.json`.
2. Right-click `install.command` and choose **Open**, then **Open** again (macOS asks the first time).
3. It says the helper is running. Keep the Mac awake while the kitchen is open.

The kitchen screen's **Printer** button shows whether the Mac has checked in, and prints a test ticket.

## Changing the printer's address or the key

Edit `config.json` (`"address"`, `"token"`) and run `install.command` again. For a new key, put the SHA-256 of the
new token in `public.print_helper.token_sha256`; the old key stops working at once.

The helper's log is `~/Library/Logs/mmmunch-kitchen-printer.log`. To remove it:
`launchctl unload ~/Library/LaunchAgents/com.mmmunch.kitchen-printer.plist` and delete that file.
