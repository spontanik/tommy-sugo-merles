#!/usr/bin/ruby
# encoding: utf-8
# The kitchen Mac's print helper.
#
# The kitchen screen (admin.mmmunch.com/kitchen) leaves each ticket in the database (the print_jobs table). Every few
# seconds this collects any waiting tickets, sends them to the receipt printer on the kitchen Wi-Fi (ESC/POS on port
# 9100) and reports back whether each printed, which the kitchen screen shows. It does the same job as the Android
# app's PrinterBridge.java, with the same tickets:
#     {"lines": [{"t": "text", "big": true, "bold": true, "center": true}, ...]}
#
# Written for the Ruby that comes with macOS (2.6), so nothing needs installing. Its settings, including its secret
# key, are in config.json beside it. install.command sets it to start with the Mac.

require "json"
require "net/http"
require "socket"
require "uri"

SUPABASE = "https://awazfdglfhmkejrctnkz.supabase.co"
PUBLIC_KEY = "sb_publishable_rJD_dad-1yr-Gkavq4QdbQ_Q-UUYs3w" # the site's public key; the secret is in config.json
PRINTER_PORT = 9100
EVERY = 3        # seconds between looks
TIMEOUT = 5      # seconds to wait for the printer
LOG = $stdout

def log(text)
  LOG.puts("#{Time.now.strftime('%Y-%m-%d %H:%M:%S')} #{text}")
  LOG.flush
end

CONFIG = JSON.parse(File.read(File.join(__dir__, "config.json")))
TOKEN = CONFIG.fetch("token")
ADDRESS = CONFIG.fetch("address", "192.168.8.27")

# Only a printer on the local network: the helper is never a way to reach anything else.
def local?(address)
  parts = address.to_s.strip.split(".")
  return false unless parts.length == 4 && parts.all? { |p| p =~ /\A\d{1,3}\z/ && p.to_i <= 255 }
  a, b = parts[0].to_i, parts[1].to_i
  a == 10 || (a == 172 && b >= 16 && b <= 31) || (a == 192 && b == 168)
end

SWAP = { "×" => "x", "·" => "-", "–" => "-", "—" => "-", "‘" => "'", "’" => "'", "“" => '"', "”" => '"', "…" => "." }

# Receipt printers only know plain letters well: "×" becomes "x", "é" becomes "e", and anything else "?".
def plain(text)
  t = text.to_s.gsub(/[×·–—‘’“”…]/) { |c| SWAP[c] }
  t = t.unicode_normalize(:nfd).gsub(/\p{Mn}/, "")
  t.each_char.map { |c| c.ord >= 32 && c.ord < 127 ? c : "?" }.join
end

ESC = "\x1b".b
GS = "\x1d".b

def encode(ticket)
  out = (ESC + "@").b # start afresh
  (ticket["lines"] || []).each do |l|
    out << ESC << "a" << (l["center"] ? 1 : 0).chr
    out << ESC << "E" << (l["bold"] ? 1 : 0).chr
    out << GS << "!" << (l["big"] ? 0x11 : 0).chr
    out << plain(l["t"]).b << "\n"
  end
  out << GS << "!\x00" << ESC << "E\x00" << ESC << "a\x00"
  out << GS << "V" << 66.chr << 4.chr # feed past the cutter, then cut
  out
end

def send_to_printer(data)
  sock = Socket.tcp(ADDRESS, PRINTER_PORT, connect_timeout: TIMEOUT)
  begin
    sock.write(data)
  ensure
    sock.close
  end
end

def rpc(name, body)
  uri = URI("#{SUPABASE}/rest/v1/rpc/#{name}")
  http = Net::HTTP.new(uri.host, uri.port)
  http.use_ssl = true
  http.open_timeout = 10
  http.read_timeout = 15
  req = Net::HTTP::Post.new(uri)
  req["apikey"] = PUBLIC_KEY
  req["Content-Type"] = "application/json"
  req["Accept-Encoding"] = "identity" # this Ruby doesn't always unpack compressed replies
  req.body = JSON.generate(body)
  res = http.request(req)
  raise "#{name} said #{res.code}: #{res.body.to_s[0, 200]}" unless res.code.to_i.between?(200, 299)
  body = res.body.to_s.dup.force_encoding(Encoding::UTF_8)
  body.empty? ? nil : JSON.parse(body)
end

def print_waiting
  jobs = rpc("claim_print_jobs", p_token: TOKEN) || []
  jobs.each do |job|
    error = nil
    begin
      send_to_printer(encode(job["ticket"] || {}))
      log("printed #{job['label']}")
    rescue StandardError => e
      error = "The printer at #{ADDRESS} didn't answer. Check it's on and on the same Wi-Fi."
      log("couldn't print #{job['label']}: #{e.class}: #{e.message}")
    end
    rpc("finish_print_job", p_token: TOKEN, p_id: job["id"], p_error: error)
  end
end

if ARGV.first == "--encode" # for testing: ticket JSON in, printer bytes out
  $stdout.binmode
  $stdout.write(encode(JSON.parse($stdin.read)))
  exit
end

abort "The printer address #{ADDRESS} isn't on the local network." unless local?(ADDRESS)
log("Kitchen print helper started, printing to #{ADDRESS}:#{PRINTER_PORT}")
loop do
  begin
    print_waiting
    sleep EVERY
  rescue Interrupt
    break
  rescue StandardError => e
    log("#{e.class}: #{e.message}")
    sleep 15 # no internet for a moment, most likely: try again shortly
  end
end
