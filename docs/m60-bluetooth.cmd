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
  // GATT, flat: bthledef.h's structures are read and written as bytes.  Service 24, characteristic 36, descriptor 32, descriptor value 80 bytes.
  [DllImport("BluetoothApis.dll")] static extern int BluetoothGATTGetServices(SafeFileHandle h, ushort n, byte[] b, out ushort got, uint f);
  [DllImport("BluetoothApis.dll")] static extern int BluetoothGATTGetCharacteristics(SafeFileHandle h, byte[] service, ushort n, byte[] b, out ushort got, uint f);
  [DllImport("BluetoothApis.dll")] static extern int BluetoothGATTGetDescriptors(SafeFileHandle h, byte[] c, ushort n, byte[] b, out ushort got, uint f);
  [DllImport("BluetoothApis.dll")] static extern int BluetoothGATTSetDescriptorValue(SafeFileHandle h, byte[] d, byte[] v, uint f);
  [DllImport("BluetoothApis.dll")] static extern int BluetoothGATTSetCharacteristicValue(SafeFileHandle h, byte[] c, byte[] v, ulong w, uint f);
  delegate void Changed(int type, IntPtr e, IntPtr context);
  [DllImport("BluetoothApis.dll")] static extern int BluetoothGATTRegisterEvent(SafeFileHandle h, int type, byte[] what, Changed f, IntPtr context, out IntPtr e, uint flags);
  [DllImport("BluetoothApis.dll")] static extern int BluetoothGATTUnregisterEvent(IntPtr e, uint flags);
  static readonly Guid FFE0 = new Guid("0000ffe0-0000-1000-8000-00805f9b34fb");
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

  // Straight: the radio chip passes FFE4 of its service FFE0 on, 31 of 32 bytes, and the keyboard answers in notifications (patch 8 and later).
  static SafeFileHandle gatt; static byte[] pipe; static IntPtr reg; static readonly Changed changed = OnChanged;
  static readonly Dictionary<int, byte[]> parts = new Dictionary<int, byte[]>();
  public static Action<byte[]> Air;                                               // for the tests, as Wire is
  static void OnChanged(int type, IntPtr e, IntPtr context) {
    try { IntPtr v = Marshal.ReadIntPtr(e, 2 * IntPtr.Size); int n = Marshal.ReadInt32(v); if (n < 0 || n > 512) return; var b = new byte[n]; Marshal.Copy(new IntPtr(v.ToInt64() + 4), b, 0, n); Notified(b); } catch {}
  }
  public static void Notified(byte[] b) { if (b.Length == 32) lock (parts) { if (b[0] >> 6 == tag) parts[b[0] & 63] = b; Monitor.Pulse(parts); } }
  static bool OpenGatt(string p) {
    gatt = CreateFileW(p, 0xc0000000, 3, IntPtr.Zero, 3, 0, IntPtr.Zero); if (gatt.IsInvalid) return false;
    var service = new byte[24]; var all = new byte[36 * 8]; ushort n; if (BluetoothGATTGetServices(gatt, 1, service, out n, 0) != 0 || n != 1) return false;
    if (BluetoothGATTGetCharacteristics(gatt, service, 8, all, out n, 0) != 0) return false; pipe = null;
    for (int i = 0; i < n; i++) if (all[36 * i + 4] != 0 && BitConverter.ToUInt16(all, 36 * i + 8) == 0xffe4) { pipe = new byte[36]; Array.Copy(all, 36 * i, pipe, 0, 36); }
    if (pipe == null) return false;
    var what = new byte[40]; what[0] = 1; pipe.CopyTo(what, 4); if (BluetoothGATTRegisterEvent(gatt, 0, what, changed, IntPtr.Zero, out reg, 0) != 0) { reg = IntPtr.Zero; return false; }
    var ds = new byte[32 * 8]; if (BluetoothGATTGetDescriptors(gatt, pipe, 8, ds, out n, 0) != 0) return false;
    for (int i = 0; i < n; i++) if (BitConverter.ToInt32(ds, 32 * i + 4) == 2) { var d = new byte[32]; Array.Copy(ds, 32 * i, d, 0, 32); var v = new byte[80]; v[0] = 2; Array.Copy(d, 8, v, 4, 20); v[24] = 1; return BluetoothGATTSetDescriptorValue(gatt, d, v, 0) == 0; }
    return false;
  }
  static void CloseGatt() { if (reg != IntPtr.Zero) BluetoothGATTUnregisterEvent(reg, 0); reg = IntPtr.Zero; if (gatt != null) gatt.Close(); gatt = null; }
  static byte[] TalkGatt(byte[] ask, int tries) {
    for (int t = 0; t < tries; t++) {
      lock (parts) { tag = tag + 1 & 3; parts.Clear(); }
      var v = new byte[36]; v[0] = 32; v[4] = (byte)(tag << 6 | ask.Length); ask.CopyTo(v, 5); var f = new byte[ask.Length + 1]; Array.Copy(v, 4, f, 0, f.Length); int c = Crc(f, f.Length); v[5 + ask.Length] = (byte)(c >> 8); v[6 + ask.Length] = (byte)c;
      if (Air != null) { var x = new byte[32]; Array.Copy(v, 4, x, 0, 32); Air(x); } else if (BluetoothGATTSetCharacteristicValue(gatt, pipe, v, 0, 0) != 0) { gone = true; throw new Fail("lost"); }
      lock (parts) for (int seen = 0; ; ) {
        byte[] p; int need = parts.TryGetValue(0, out p) ? (p[1] + 3 + 30) / 31 : 99, have = 0; while (have < need && parts.ContainsKey(have)) have++;
        if (have == need) {
          var a = new byte[31 * need]; for (int i = 0; i < need; i++) Array.Copy(parts[i], 1, a, 31 * i, 31); if (Crc(a, a[0] + 3) != 0) break;
          var o = new byte[a[0]]; Array.Copy(a, 1, o, 0, o.Length); return o; }
        int was = parts.Count; if (!Monitor.Wait(parts, was == 0 ? 1500 : 500) && parts.Count == was) break; seen++; if (seen > 200) break;
      }
    }
    throw new Fail("silent");
  }

  static void Close() { CloseGatt(); if (input != null) try { input.Close(); } catch {} if (leds != null) leds.Close(); input = null; leds = null; cache = null; gap = 0; most = 192; }
  static bool Hello(int tries = 3) { byte[] a = Talk(new byte[] { 0xb1, (byte)gap }, tries); return a.Length == 4 && a[0] == 0x4d && a[1] == 0x36 && a[2] == 0x30; }
  // For tests/bluetooth.test.mjs: a stand-in for the keyboard takes the LED values and puts its usages into the queue.
  public static Action<int> Wire; public static void Usage(ushort u) { lock (got) { got.Enqueue(u); Monitor.Pulse(got); } }
  static void Open() {
    if (Wire != null) { if (!wired) { wired = true; Hello(); } return; }
    if (Air != null) { if (!wired) { wired = true; Hello(); } return; }
    if ((leds != null || gatt != null) && !gone) return;
    Close(); bool seen = false;
    foreach (string p in Paths(FFE0)) if (p.Contains("0c45_pid&fefe")) { seen = true; gone = false; try { if (OpenGatt(p) && Hello()) return; } catch (Fail) {} Close(); }
    var hid = Paths(HID);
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
    if (gatt != null || Air != null) return TalkGatt(ask, tries);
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
  static long btHeard = -100000;
  static byte[] AskBt(byte[] q) { try { var r = Ask(q); btHeard = Now; return r; } catch (Fail e) { if (e.Message == "silent") gone = true; throw; } }   // opened again next time: it may have left and come back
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
      if (cmd == 0x19) { var w = Talk(new byte[] { 0xb3 }, 2); var all = new byte[8 + w.Length]; Array.Copy(o, all, 8); w.CopyTo(all, 8); return all; }   // live travel: as much as there is, not one message
      cache = null; var s = new byte[4 + (cmd == 0x40 ? 0 : n)]; s[0] = (byte)cmd; s[1] = (byte)(n | (q[6] != 0 ? 0x80 : 0)); s[2] = q[3]; s[3] = q[4]; Array.Copy(q, 8, s, 4, s.Length - 4);
      if (cmd == 0x45) { Talk(s, 1); return o; }                                   // restarts, so there is no answer
      var r = Patient(s); if (cmd >> 4 != 2 && cmd != 0x42) Array.Copy(r, 0, o, 8, Math.Min(r.Length, 24)); return o;
    }
  }
  // The cable and the dongle. The browser forgets that it may use them whenever they are unplugged (they have no serial number), this program needs no permission.
  static readonly System.Diagnostics.Stopwatch clock = System.Diagnostics.Stopwatch.StartNew(); static long Now { get { return clock.ElapsedMilliseconds; } }
  public static Func<string, byte[], byte[]> Board;                               // for the tests: way, message -> reply
  class Port {
    readonly string way, id; readonly int usage, page, size, gap, wait; FileStream input, output; readonly object one = new object(), box = new object();
    byte[] want, got; long last; public long Heard = -100000; bool streaming; long asked; readonly List<byte[]> samples = new List<byte[]>(); readonly Dictionary<int, long> down = new Dictionary<int, long>();
    public Port(string way, string id, int page, int usage, int size, int gap, int wait) { this.way = way; this.id = id; this.page = page; this.usage = usage; this.size = size; this.gap = gap; this.wait = wait; }
    void Open() {
      if (Board != null || output != null) return;
      foreach (string p in Paths(HID)) {
        if (!p.Contains(id)) continue; var c = new ushort[32]; IntPtr pp;
        using (var q = CreateFileW(p, 0, 3, IntPtr.Zero, 3, 0, IntPtr.Zero)) { if (q.IsInvalid || !HidD_GetPreparsedData(q, out pp)) continue; HidP_GetCaps(pp, c); HidD_FreePreparsedData(pp); }
        if (c[0] != usage || c[1] != page) continue;
        var r = CreateFileW(p, 0x80000000, 3, IntPtr.Zero, 3, 0x40000000, IntPtr.Zero); var w = CreateFileW(p, 0x40000000, 3, IntPtr.Zero, 3, 0x40000000, IntPtr.Zero);
        if (r.IsInvalid || w.IsInvalid) { r.Close(); w.Close(); continue; }
        input = new FileStream(r, FileAccess.Read, 1, true); output = new FileStream(w, FileAccess.Write, 1, true); streaming = false; var me = input;
        var t = new Thread(delegate() { var b = new byte[size + 1]; try { while (true) { int n = me.Read(b, 0, b.Length); if (n == 0) break; if (n == b.Length) { var d = new byte[size]; Array.Copy(b, 1, d, 0, size); Came(d); } } } catch {} if (input == me) Close(); });
        t.IsBackground = true; t.Start(); return;
      }
      throw new Fail("none");
    }
    void Close() { var a = input; var b = output; input = null; output = null; streaming = false; try { if (a != null) a.Close(); } catch {} try { if (b != null) b.Close(); } catch {} }
    void Came(byte[] d) {
      if (d[0] == 0x55 && d[1] == 0xfb) {                                          // live travel: a message for each scan of a pressed key; one in 8 ms is enough
        long t = Now, was; int v = d[10] | d[11] << 8; if (d[2] > 95 || v > 500) return;
        lock (samples) { if (down.TryGetValue(d[2], out was) && t - was < 8) return; down[d[2]] = t; Add(d[2], v, t); } return;
      }
      lock (box) { if (want != null && d[0] == 0x55 && d[1] == want[1] && d[2] == want[2] && d[3] == want[3] && d[4] == want[4]) { got = d; Monitor.Pulse(box); } }
    }
    void Add(int key, int depth, long t) { samples.Add(new byte[] { (byte)(key | depth >> 8 << 7), (byte)depth, (byte)(t >> 2) }); if (samples.Count > 250) samples.RemoveAt(0); }
    byte[] Talk(byte[] q, int tries, int ms) {
      lock (one) {
        Open(); if (Board != null) { var x = Board(way, q); if (x == null) throw new Fail("silent"); Heard = Now; return x; }
        var o = new byte[size + 1]; Array.Copy(q, 0, o, 1, 32);
        for (int t = 0; t < tries; t++) {
          long rest = last + gap * (t + 1) - Now; if (rest > 0) Thread.Sleep((int)rest);
          lock (box) { want = q; got = null; }
          var f = output; if (f == null) throw new Fail("lost");
          try { var w = f.BeginWrite(o, 0, o.Length, null, null); if (!w.AsyncWaitHandle.WaitOne(500)) { Close(); throw new Fail("silent"); } f.EndWrite(w); } catch (IOException) { Close(); throw new Fail("lost"); } catch (ObjectDisposedException) { throw new Fail("lost"); }
          byte[] a; lock (box) { for (long end = Now + ms; got == null && output != null && Now < end; ) Monitor.Wait(box, (int)Math.Max(1, Math.Min(100, end - Now))); a = got; want = null; } last = Now;
          if (a != null) { Heard = last; return a; }
        }
        throw new Fail("silent");
      }
    }
    static byte[] Message(int cmd, int n) { var q = new byte[32]; q[0] = 0xaa; q[1] = (byte)cmd; q[2] = (byte)n; q[6] = 1; return q; }
    public bool Probe() { try { Talk(Message(0x10, 24), 1, way == "usb" ? 250 : 500); return true; } catch (Fail) { return false; } }
    public byte[] Ask(byte[] q) {
      int cmd = q[1]; if (q[0] != 0xaa || q[2] > 24 || !(cmd >= 0x10 && cmd <= 0x19 || cmd >= 0x21 && cmd <= 0x28 || cmd >= 0x40 && cmd <= 0x45)) throw new FormatException();
      if (cmd == 0x19 && way == "usb") return Travel(q);
      byte[] a; if (cmd == 0x45) { a = (byte[])q.Clone(); a[0] = 0x55; try { Talk(q, 1, wait); } catch (Fail) {} } else a = cmd == 0x19 ? Talk(q, 4, 80) : Talk(q, 5, wait);                    // live travel: a lost answer is not worth waiting for
      var o = new byte[32]; Array.Copy(a, o, 32); return o;
    }
    // Over the cable the keyboard sends by itself. Here it becomes what tools/patch_travel.py gives over the other links, so the page needs one way only.
    byte[] Travel(byte[] q) {
      asked = Now; if (!streaming) { lock (samples) { samples.Clear(); down.Clear(); } Talk(Message(0x66, 0), 2, wait); streaming = true; }
      lock (samples) {
        long t = Now; foreach (int k in new List<int>(down.Keys)) if (t - down[k] > 30) { Add(k, 0, down[k] + 8); down.Remove(k); }
        int n = Math.Min(62, samples.Count); samples.RemoveRange(0, samples.Count - n); var o = new byte[10 + 3 * n]; Array.Copy(q, o, 8); o[0] = 0x55; o[8] = (byte)n; o[9] = (byte)(t >> 2);
        for (int i = 0; i < n; i++) samples[i].CopyTo(o, 10 + 3 * i); samples.Clear(); return o;
      }
    }
    public void Tick() { if (streaming && Now - asked > 2000) { streaming = false; try { Talk(Message(0x67, 0), 2, wait); } catch (Fail) {} } }
  }
  static readonly Port usb = new Port("usb", "vid_0c45&pid_80a1", 0xff68, 0x61, 64, 0, 600), air = new Port("air", "vid_0c45&pid_fefc", 0xff80, 1, 32, 28, 900);

  // Which link is the keyboard on? Windows knows by itself whether the cable is there. That a Bluetooth keyboard is connected is not enough: its radio chip can
  // hold that link while the switch is on 2.4G, so the keyboard itself has to answer there as well.
  // The dongle has to be asked, as it stays plugged in whatever the switch says, but only until it answers: steady questions make the
  // 2.4G link drop. So after the keyboard left another link it is asked each second for 12 seconds, then every 20, and when the page says /look.
  [DllImport("cfgmgr32.dll", CharSet=CharSet.Unicode)] static extern int CM_Locate_DevNodeW(out uint node, string id, uint f);
  [DllImport("cfgmgr32.dll")] static extern int CM_Get_Parent(out uint parent, uint node, uint f);
  [DllImport("cfgmgr32.dll")] static extern int CM_Get_DevNode_Status(out uint status, out uint problem, uint node, uint f);
  static bool Connected(string p) {                                                // path of the service -> the keyboard it belongs to -> DN_DEVICE_DISCONNECTED
    int e = p.LastIndexOf('#'); uint n, k, s, x; if (e < 5) return false;
    return CM_Locate_DevNodeW(out n, p.Substring(4, e - 4).Replace('#', '\\'), 0) == 0 && CM_Get_Parent(out k, n, 0) == 0 && CM_Get_DevNode_Status(out s, out x, k, 0) == 0 && (s & 0x02000000) == 0;
  }
  public static Func<string, bool> Near;                                          // for the tests
  static bool IsNear(string w) {
    if (Near != null) return Near(w); if (Board != null) return w != "bt"; if (Wire != null || Air != null) return w == "bt";
    if (w == "bt") { foreach (string p in Paths(FFE0)) if (p.Contains("0c45_pid&fefe") && Connected(p)) return true; return false; }
    string id = w == "usb" ? "vid_0c45&pid_80a1" : "vid_0c45&pid_fefc"; foreach (string p in Paths(HID)) if (p.Contains(id)) return true; return false;
  }
  // One question straight over Bluetooth, on a thread of its own: without an answer it takes 1.5 s. Patch 5 to 7 (lock LEDs) has no such way, there Windows is believed.
  static bool btOn, btBusy; static int btSilent; static long btNext;
  static bool ProbeBt() {
    var q = new byte[] { 0xb0, 0x10, 0, 0, 24 }; if (Board != null) return Board("bt", q) != null; if (Wire != null || Air != null) return true;
    lock (gate) {
      if (leds != null && !gone) return true;
      try {
        if (gatt == null || gone) { Close(); bool ok = false; foreach (string p in Paths(FFE0)) if (p.Contains("0c45_pid&fefe") && Connected(p) && (ok = OpenGatt(p))) break; if (!ok) { Close(); return false; } gone = false; }
        TalkGatt(q, 1); return true;
      } catch (Fail) { gone = true; return false; }
    }
  }
  static bool AnswersBt() {
    if (!IsNear("bt")) { btOn = false; btSilent = 0; btNext = 0; return false; }
    if (Now - btHeard < 1500) { btOn = true; btSilent = 0; }
    else if (!btBusy && Now >= btNext) {
      btBusy = true;
      ThreadPool.QueueUserWorkItem(delegate {
        bool ok = false; try { ok = ProbeBt(); } catch {}
        if (ok) { btHeard = Now; btOn = true; btSilent = 0; } else if (++btSilent > 1) btOn = false;
        btNext = Now + (ok || btSilent < 2 ? 0 : at == "air" ? 3000 : 1000); btBusy = false;
      });
    }
    return btOn;
  }
  static string at = ""; static int change = 1; static bool known, look, usbOn; static long wanted = -100000, usbNext, airNext, airUntil; static readonly object news = new object();
  static string Find() {
    string on = at;
    if (IsNear("usb")) {
      if (on == "usb" && Now - usb.Heard < 700) return on;
      if (Now >= usbNext) { usbOn = usb.Probe() || on == "usb" && usb.Probe(); usbNext = Now + 700; } if (usbOn) return "usb";
    } else usbOn = false;
    if (AnswersBt()) return "bt"; if (!known && btSilent < 2 && IsNear("bt")) return null;                  // not decided yet
    if (on == "usb" || on == "bt") { airNext = 0; airUntil = Now + 12000; return ""; }
    if (!IsNear("air")) return "";
    if (look || !known) { look = false; airNext = 0; airUntil = Now + 12000; if (on == "air") return ""; }     // "" first, so the page also hears that it is back
    if (on == "air") return on;
    if (Now < airNext) return "";
    bool ok = air.Probe() || !known && air.Probe(); airNext = Now + (Now < airUntil ? 1000 : 20000); return ok ? "air" : "";
  }
  static void Watch() {
    while (true) {
      Thread.Sleep(200);
      if (Now - wanted > 5000) { lock (news) { known = false; at = ""; } continue; }
      string w; try { w = Find(); } catch { continue; } if (w == null) continue;
      lock (news) { if (w != at) { at = w; change++; } known = true; Monitor.PulseAll(news); }
    }
  }
  // The page waits here until the keyboard moves: it gets a number, sends it with the next question, and is answered as soon as there is another one.
  static string Next(int seen) {
    long end = Now + 20000; wanted = Now;
    lock (news) { while ((!known || change == seen) && Now < end) { wanted = Now; lastCall = DateTime.UtcNow; Monitor.Wait(news, 1000); } return known ? change + " " + at : ""; }
  }
  static DateTime lastCall = DateTime.UtcNow;
  static void Idle() { while (true) { Thread.Sleep(100); usb.Tick(); if (dirty && (DateTime.UtcNow - lastUse).TotalMilliseconds > 400 && Monitor.TryEnter(gate)) try { if (dirty && (leds != null || Wire != null)) Restore(); } catch (Fail) { } finally { Monitor.Exit(gate); }
    if (!dirty && (DateTime.UtcNow - lastCall).TotalMinutes > 15) Environment.Exit(0); } }

  public static int PORT = 18088;                                                 // the tests take another one
  public static void Serve() {
    var l = new TcpListener(IPAddress.Loopback, PORT); l.ExclusiveAddressUse = true; l.Start(); var i = new Thread(Idle); i.IsBackground = true; i.Start(); var w = new Thread(Watch); w.IsBackground = true; w.Start();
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
    else if (ok && lines[0].StartsWith("GET /hello ")) { status = "200 OK"; body = "M60 6"; }
    else if (ok && lines[0].StartsWith("GET /where ")) { wanted = Now; status = "200 OK"; body = at; }                                // for older pages
    else if (ok && lines[0].StartsWith("GET /next/")) { int seen; int.TryParse(lines[0].Substring(10).Split(' ')[0], out seen); body = Next(seen); status = "200 OK"; }
    else if (ok && lines[0].StartsWith("GET /look ")) { wanted = Now; look = true; status = "200 OK"; }
    else if (ok && lines[0].StartsWith("POST /ask") && size == 64) {
      var t = new byte[64]; int a = 0, r; while (a < 64 && (r = s.Read(t, a, 64 - a)) > 0) a += r;
      try { var q = new byte[32]; for (int j = 0; j < 32; j++) q[j] = Convert.ToByte(Encoding.ASCII.GetString(t, j * 2, 2), 16); body = BitConverter.ToString(lines[0].StartsWith("POST /ask/usb ") ? usb.Ask(q) : lines[0].StartsWith("POST /ask/air ") ? air.Ask(q) : AskBt(q)).Replace("-", ""); status = "200 OK"; }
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
  Set-ItemProperty $k DisplayName $name; Set-ItemProperty $k Publisher 'kida7/mini60he-max-fw'; Set-ItemProperty $k DisplayVersion '6'
  Set-ItemProperty $k UninstallString "`"$env:SystemRoot\System32\cmd.exe`" /d /c call `"$file`" uninstall"; Set-ItemProperty $k NoModify 1 -Type DWord; Set-ItemProperty $k NoRepair 1 -Type DWord
  # An older version that still runs would keep the port. Only this program is ended, nothing else that may listen there.
  foreach ($c in @(Get-NetTCPConnection -LocalPort 18088 -State Listen -ErrorAction SilentlyContinue)) {
    $p = Get-CimInstance Win32_Process -Filter "ProcessId=$($c.OwningProcess)"
    if ($p.Name -eq 'powershell.exe' -and $p.CommandLine -like '*$env:SELF*#POWER*SHELL#*') { Stop-Process -Id $p.ProcessId -Force; Start-Sleep -Milliseconds 500 }
  }
  Start-Process 'm60-bluetooth:start'
  Write-Host 'Da cai xong. Quay lai trang cai dat, trang se tu ket noi. Tu lan sau chi can bam "Ket noi".'
  Write-Host 'Installed. Go back to the settings page, it connects by itself. From now on just press "Connect".'
} catch { Write-Host "Khong cai duoc / Could not install: $($_.Exception.Message)" }
