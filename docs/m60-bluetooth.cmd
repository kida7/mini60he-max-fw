@echo off
rem Lets the settings page reach an MINI60HE MAX connected by Bluetooth. Open it once to install it, afterwards the page starts it.
rem For this Windows account only, no administrator rights: it copies itself to %LOCALAPPDATA%\M60Bluetooth and registers the address
rem m60-bluetooth: for the page. While it runs there is a minimized window. It listens only on this computer (127.0.0.1:18088)
rem and ends by itself after 15 minutes without the page. Remove it in Windows Settings, Apps.
rem How it works: https://github.com/kida7/mini60he-max-fw
title MINI60HE MAX - Bluetooth
if "%~1"=="uninstall" goto uninstall
set "SELF=%~f0"
set "M60_DO=install"
if "%~1"=="run" set "M60_DO=run"
powershell -NoProfile -ExecutionPolicy Bypass -Command "$s=[IO.File]::ReadAllText($env:SELF); iex $s.Substring($s.IndexOf('#POWER'+'SHELL#'))"
if not "%~1"=="run" if not defined M60_NO_PAUSE pause
exit
:uninstall
reg delete HKCU\Software\Classes\m60-bluetooth /f >nul 2>&1
reg delete HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\M60Bluetooth /f >nul 2>&1
cd /d "%TEMP%"
(goto) 2>nul & del "%LOCALAPPDATA%\M60Bluetooth\m60-bluetooth.cmd" & rmdir "%LOCALAPPDATA%\M60Bluetooth"
#POWERSHELL#
$code = @'
using System; using System.Collections.Generic; using System.IO; using System.Net; using System.Net.Sockets; using System.Runtime.InteropServices; using System.Text; using System.Threading; using Microsoft.Win32.SafeHandles;
public static class M60 {
  [StructLayout(LayoutKind.Sequential)] struct Iface { public int cb; public Guid g; public int f; public IntPtr r; }
  [DllImport("setupapi.dll", CharSet=CharSet.Unicode)] static extern IntPtr SetupDiGetClassDevsW(ref Guid g, IntPtr e, IntPtr w, int f);
  [DllImport("setupapi.dll")] static extern bool SetupDiEnumDeviceInterfaces(IntPtr s, IntPtr d, ref Guid g, int i, ref Iface x);
  [DllImport("setupapi.dll", CharSet=CharSet.Unicode)] static extern bool SetupDiGetDeviceInterfaceDetailW(IntPtr s, ref Iface x, IntPtr b, int n, IntPtr r, IntPtr d);
  [DllImport("setupapi.dll")] static extern bool SetupDiDestroyDeviceInfoList(IntPtr s);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern SafeFileHandle CreateFileW(string p, uint a, int s, IntPtr q, int c, int f, IntPtr t);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool DeviceIoControl(SafeFileHandle h, uint c, ushort[] i, int ni, ushort[] o, int no, out int n, IntPtr v);
  [DllImport("hid.dll")] static extern bool HidD_GetPreparsedData(SafeFileHandle h, out IntPtr p);
  [DllImport("hid.dll")] static extern bool HidD_FreePreparsedData(IntPtr p);
  [DllImport("hid.dll")] static extern int HidP_GetCaps(IntPtr p, ushort[] c);
  [DllImport("user32.dll")] static extern short GetKeyState(int k);
  static readonly Guid HID = new Guid("4d1e55b2-f16f-11cf-88cb-001111000030"), KBD = new Guid("884b96c3-56ef-11d1-bc8c-00a0c91405dd");
  public class Fail : Exception { public Fail(string s) : base(s) {} }

  static List<string> Paths(Guid g) {
    var l = new List<string>(); IntPtr s = SetupDiGetClassDevsW(ref g, IntPtr.Zero, IntPtr.Zero, 0x12), b = Marshal.AllocHGlobal(2048);
    for (int i = 0; ; i++) {
      var x = new Iface(); x.cb = Marshal.SizeOf(typeof(Iface));
      if (!SetupDiEnumDeviceInterfaces(s, IntPtr.Zero, ref g, i, ref x)) break;
      Marshal.WriteInt32(b, IntPtr.Size == 8 ? 8 : 6);
      if (SetupDiGetDeviceInterfaceDetailW(s, ref x, b, 2048, IntPtr.Zero, IntPtr.Zero)) l.Add(Marshal.PtrToStringUni(new IntPtr(b.ToInt64() + 4)).ToLowerInvariant());
    }
    Marshal.FreeHGlobal(b); SetupDiDestroyDeviceInfoList(s); return l;
  }
  // The part of the path that names one Bluetooth keyboard, without the collection number
  static string Unit(string p) { int a = p.IndexOf("_dev_"), b = p.IndexOf("&col", a < 0 ? 0 : a); return p.Contains("{00001812-") && p.Contains("0c45_pid&fefe") && a > 0 && b > a ? p.Substring(a, b - a) : null; }

  static SafeFileHandle leds; static FileStream input; static readonly object gate = new object();
  static readonly Queue<ushort> got = new Queue<ushort>(); static int tag, shown; static DateTime lastUse; static bool dirty; static bool gone, wired;

  static void Close() { if (input != null) try { input.Close(); } catch {} if (leds != null) leds.Close(); input = null; leds = null; cache = null; gap = 0; most = 192; }
  static bool Hello() { byte[] a = Talk(new byte[] { 0xb1, 0 }, 3); return a.Length == 4 && a[0] == 0x4d && a[1] == 0x36 && a[2] == 0x30; }
  // For tests/bluetooth.test.mjs: a stand-in for the keyboard takes the LED values and puts its usages into the queue.
  public static Action<int> Wire; public static void Usage(ushort u) { lock (got) { got.Enqueue(u); Monitor.Pulse(got); } }
  static void Open() {
    if (Wire != null) { if (!wired) { wired = true; Hello(); } return; }
    if (leds != null && !gone) return;
    Close(); bool seen = false; var hid = Paths(HID);
    foreach (string k in Paths(KBD)) {
      string u = Unit(k); if (u == null) continue; seen = true;
      foreach (string p in hid) {
        if (Unit(p) != u) continue;
        var c = new ushort[32]; IntPtr pp;
        using (var q = CreateFileW(p, 0, 3, IntPtr.Zero, 3, 0, IntPtr.Zero)) { if (q.IsInvalid || !HidD_GetPreparsedData(q, out pp)) continue; HidP_GetCaps(pp, c); HidD_FreePreparsedData(pp); }
        if (c[0] != 1 || c[1] != 12 || c[2] != 3) continue;                      // consumer keys, 16 bits
        leds = CreateFileW(k, 0, 3, IntPtr.Zero, 3, 0, IntPtr.Zero); var h = CreateFileW(p, 0x80000000, 3, IntPtr.Zero, 3, 0x40000000, IntPtr.Zero);
        if (leds.IsInvalid || h.IsInvalid) { Close(); continue; }
        input = new FileStream(h, FileAccess.Read, 3, true); gone = false; var me = input;
        var t = new Thread(delegate() { Listen(me); }); t.IsBackground = true; t.Start();
        try { if (Hello()) return; } catch (Fail) {}
        try { Restore(); } catch (Fail) {}
        Close();                                                                  // the other keyboard interface, or another model
      }
    }
    throw new Fail(seen ? "old" : "none");
  }
  static void Listen(FileStream f) {
    var b = new byte[3];
    try { while (true) { int n = f.Read(b, 0, 3); if (n == 0) break; if (n == 3) lock (got) { got.Enqueue((ushort)(b[1] | b[2] << 8)); Monitor.Pulse(got); } } } catch {}
    if (f == input) gone = true;
  }
  static ushort Crc(byte[] d, int n) { int c = 0xffff; for (int j = 0; j < n; j++) { c ^= d[j] << 8; for (int i = 0; i < 8; i++) c = (c & 0x8000) != 0 ? (c << 1 ^ 0x1021) & 0xffff : c << 1; } return (ushort)c; }
  static void Leds(int v) { if (Wire != null) { Wire(v); return; } int n; if (!DeviceIoControl(leds, 0x000b0008, new ushort[] { 0, (ushort)v }, 4, null, 0, out n, IntPtr.Zero)) { gone = true; throw new Fail("lost"); } }
  // Windows counts Scroll 1, Num 2, Caps 4; the keyboard counts Num 1, Caps 2, Scroll 4.
  static int ToWin(int v) { return v >> 2 & 1 | (v & 3) << 1; }
  static void Restore() { dirty = false; Leds((GetKeyState(0x91) & 1) | (GetKeyState(0x90) & 1) << 1 | (GetKeyState(0x14) & 1) << 2); }

  static byte[] Talk(byte[] ask, int tries) {
    for (int t = 0; t < tries; t++) {
      tag = tag + 1 & 3; lock (got) got.Clear();
      var f = new byte[ask.Length + 3]; f[0] = (byte)(tag << 6 | ask.Length); ask.CopyTo(f, 1); int c = Crc(f, ask.Length + 1); f[ask.Length + 1] = (byte)(c >> 8); f[ask.Length + 2] = (byte)c;
      int v = shown; dirty = true; Leds(ToWin(v));                               // start from a known value, Windows may have changed it
      v = v + 5 & 7; Leds(ToWin(v)); v = v + 6 & 7; Leds(ToWin(v));
      foreach (byte b in f) for (int s = 6; s >= 0; s -= 2) { v = v + 1 + (b >> s & 3) & 7; Leds(ToWin(v)); } shown = v;
      byte[] a = Answer(700 + f.Length * 60); lastUse = DateTime.UtcNow; if (a != null) return a;
      if (gone) throw new Fail("lost");
    }
    throw new Fail("silent");
  }
  static byte[] Answer(int first) {
    var r = new List<byte>(); int bits = 0, n = 0, last = -1, wait = first; bool on = false;
    while (true) {
      ushort u;
      lock (got) { if (got.Count == 0 && !Monitor.Wait(got, wait)) return null; if (got.Count == 0) continue; u = got.Dequeue(); }
      if (u == (0x7f00 | tag)) { on = true; wait = 700; continue; }
      if (on && u == 0) return null;                                               // the end, and something is missing
      if (!on || (u & 0x8000) == 0) continue;
      int g = u >> 14 & 1; if (g == last) continue; last = g;
      bits |= (u & 0x3fff) << n; n += 14; while (n >= 8) { r.Add((byte)bits); bits >>= 8; n -= 8; }
      if (r.Count >= r[0] + 3) { var a = r.ToArray(); if (Crc(a, a[0] + 3) != 0) return null; var o = new byte[a[0]]; Array.Copy(a, 1, o, 0, o.Length); return o; }
    }
  }

  // The page sends the 32-byte messages of the 2.4G link: AA command size address(2) 0 last 0 payload. Reads are read ahead; any other
  // command, and time, makes what was read invalid.
  static byte[] cache; static int cacheCmd, cacheAt, gap; static DateTime cacheTime;
  static int Ahead(int cmd, int at) { return cmd == 0x10 || cmd == 0x11 ? 56 - at : cmd == 0x13 ? 16 - at : cmd == 0x41 ? 192 : Math.Min(192, 512 - at % 512); }
  static int most = 192;                                                           // halved when answers get lost
  static byte[] Patient(byte[] q) {
    for (int t = 0; ; t++) try { if (q[0] == 0xb0 && q[4] > most) q[4] = (byte)most; return Talk(q, 1); }
      catch (Fail e) { if (t == 7 || e.Message != "silent") throw; if (q[0] == 0xb0 && most > 24) most /= 2; if (t > 0 && gap < 40) { gap += 10; try { Talk(new byte[] { 0xb1, (byte)gap }, 2); } catch (Fail) {} } }  // answers get lost: ask for a slower pace
  }
  public static byte[] Ask(byte[] q) {
    lock (gate) {
      int cmd = q[1], n = q[2], at = q[3] | q[4] << 8; if (q[0] != 0xaa || n > 24) throw new FormatException();
      Open(); var o = new byte[32]; Array.Copy(q, o, 8); o[0] = 0x55;
      if (cmd >= 0x10 && cmd <= 0x18 || cmd == 0x41) {
        int unit = cmd == 0x41 ? 4 : 1;
        if (cache == null || cacheCmd != cmd || at < cacheAt || (at - cacheAt) * unit + n > cache.Length || (DateTime.UtcNow - cacheTime).TotalSeconds > 3) {
          int size = Math.Max(n, Ahead(cmd, at)); cache = null; var b = Patient(new byte[] { 0xb0, (byte)cmd, (byte)at, (byte)(at >> 8), (byte)size });
          if (b.Length < n) throw new Fail("silent"); cache = b; cacheCmd = cmd; cacheAt = at; cacheTime = DateTime.UtcNow;
        }
        Array.Copy(cache, (at - cacheAt) * unit, o, 8, n); return o;
      }
      cache = null; var s = new byte[4 + (cmd == 0x40 ? 0 : n)]; s[0] = (byte)cmd; s[1] = (byte)(n | (q[6] != 0 ? 0x80 : 0)); s[2] = q[3]; s[3] = q[4]; Array.Copy(q, 8, s, 4, s.Length - 4);
      if (cmd == 0x45) { Talk(s, 1); return o; }                                   // restarts, so there is no answer
      var r = Patient(s); if (cmd >> 4 != 2 && cmd != 0x42) Array.Copy(r, 0, o, 8, Math.Min(r.Length, 24)); return o;
    }
  }
  static DateTime lastCall = DateTime.UtcNow;
  static void Idle() { while (true) { Thread.Sleep(100); if (dirty && (DateTime.UtcNow - lastUse).TotalMilliseconds > 400 && Monitor.TryEnter(gate)) try { if (dirty && (leds != null || Wire != null)) Restore(); } catch (Fail) { } finally { Monitor.Exit(gate); }
    if (!dirty && (DateTime.UtcNow - lastCall).TotalMinutes > 15) Environment.Exit(0); } }

  public const int PORT = 18088;
  public static void Serve() {
    var l = new TcpListener(IPAddress.Loopback, PORT); l.ExclusiveAddressUse = true; l.Start(); var i = new Thread(Idle); i.IsBackground = true; i.Start();
    while (true) { var c = l.AcceptTcpClient(); ThreadPool.QueueUserWorkItem(delegate { try { using (c) One(c); } catch {} }); }
  }
  static void One(TcpClient c) {
    c.ReceiveTimeout = 5000; var s = c.GetStream(); var h = new StringBuilder(); int b;
    while (h.Length < 8192 && (b = s.ReadByte()) >= 0) { h.Append((char)b); if (b == '\n' && h.ToString().EndsWith("\r\n\r\n")) break; }
    string[] lines = h.ToString().Split(new[] { "\r\n" }, StringSplitOptions.None); string origin = "", host = ""; int size = 0;
    foreach (string x in lines) { int j = x.IndexOf(':'); if (j < 0) continue; string n = x.Substring(0, j).ToLowerInvariant(), v = x.Substring(j + 1).Trim(); if (n == "origin") origin = v; if (n == "host") host = v; if (n == "content-length") int.TryParse(v, out size); }
    // Only the settings page may talk to the keyboard, whatever else is open in the browser.
    bool ok = host == "127.0.0.1:" + PORT && origin == "https://kida7.github.io"; if (ok) lastCall = DateTime.UtcNow;
    string status = "403 Forbidden", body = "";
    if (ok && lines[0].StartsWith("OPTIONS ")) status = "204 No Content";
    else if (ok && lines[0].StartsWith("GET /hello ")) { status = "200 OK"; body = "M60 1"; }
    else if (ok && lines[0].StartsWith("POST /ask ") && size == 64) {
      var t = new byte[64]; int a = 0, r; while (a < 64 && (r = s.Read(t, a, 64 - a)) > 0) a += r;
      try { var q = new byte[32]; for (int j = 0; j < 32; j++) q[j] = Convert.ToByte(Encoding.ASCII.GetString(t, j * 2, 2), 16); body = BitConverter.ToString(Ask(q)).Replace("-", ""); status = "200 OK"; }
      catch (Fail e) { body = e.Message; status = "503 Service Unavailable"; }
      catch (FormatException) { status = "400 Bad Request"; }
    } else if (ok) status = "404 Not Found";
    string head = "HTTP/1.1 " + status + "\r\nContent-Type: text/plain\r\nContent-Length: " + body.Length + "\r\nCache-Control: no-store\r\nVary: Origin\r\nConnection: close\r\n";
    if (ok) head += "Access-Control-Allow-Origin: " + origin + "\r\nAccess-Control-Allow-Methods: POST\r\nAccess-Control-Allow-Private-Network: true\r\nAccess-Control-Allow-Local-Network: true\r\n";
    var z = Encoding.ASCII.GetBytes(head + "\r\n" + body); s.Write(z, 0, z.Length); s.Flush(); c.Client.Shutdown(SocketShutdown.Send);
  }
}
'@
$ErrorActionPreference = 'Stop'
if ($env:M60_DO -eq 'run') {
  Write-Host 'MINI60HE MAX - Bluetooth. Tu dong sau 15 phut khong dung / Closes by itself after 15 minutes without use.'
  try { Add-Type -TypeDefinition $code -Language CSharp; [M60]::Serve() } catch { }   # started twice: the port is taken and this one ends
  return
}
try {
  $dir = Join-Path $env:LOCALAPPDATA 'M60Bluetooth'; $file = Join-Path $dir 'm60-bluetooth.cmd'; $name = 'MINI60HE MAX Bluetooth'
  [void](New-Item -ItemType Directory -Force $dir); if ($env:SELF -ne $file) { Copy-Item -Force $env:SELF $file }
  # Nothing from the address is passed on, so a page can start this and nothing more.
  $run = "`"$env:SystemRoot\System32\cmd.exe`" /d /c start `"MINI60HE MAX - Bluetooth`" /min `"$env:SystemRoot\System32\cmd.exe`" /d /c call `"$file`" run"
  $k = 'HKCU:\Software\Classes\m60-bluetooth'; [void](New-Item -Force "$k\shell\open\command"); [void](New-Item -Force "$k\Application")
  Set-ItemProperty $k '(default)' "URL:$name"; Set-ItemProperty $k 'URL Protocol' ''; Set-ItemProperty "$k\Application" ApplicationName $name; Set-ItemProperty "$k\shell\open" FriendlyAppName $name
  Set-ItemProperty "$k\shell\open\command" '(default)' $run
  $k = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\M60Bluetooth'; [void](New-Item -Force $k)
  Set-ItemProperty $k DisplayName $name; Set-ItemProperty $k Publisher 'kida7/mini60he-max-fw'; Set-ItemProperty $k DisplayVersion '1'
  Set-ItemProperty $k UninstallString "`"$env:SystemRoot\System32\cmd.exe`" /d /c call `"$file`" uninstall"; Set-ItemProperty $k NoModify 1 -Type DWord; Set-ItemProperty $k NoRepair 1 -Type DWord
  Start-Process 'm60-bluetooth:start'
  Write-Host 'Da cai xong. Quay lai trang cai dat, trang se tu ket noi. Tu lan sau chi can bam "Bluetooth".'
  Write-Host 'Installed. Go back to the settings page, it connects by itself. From now on just press "Bluetooth".'
} catch { Write-Host "Khong cai duoc / Could not install: $($_.Exception.Message)" }
