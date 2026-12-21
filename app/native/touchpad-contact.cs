using System;
using System.Collections.Generic;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

// Use one stream for movement and release while the calendar is foreground.
// Only relative two-finger movement is sent to Electron.
internal static class TouchpadContact
{
    private const uint RawInput = 0x10000003;
    private const uint PreparsedData = 0x20000005;
    private const int HidSuccess = 0x00110000;
    private const ushort Digitizer = 0x0D;

    [StructLayout(LayoutKind.Sequential)]
    private struct RawDevice
    {
        public ushort UsagePage, Usage;
        public uint Flags;
        public IntPtr Window;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct RawHeader
    {
        public uint Type, Size;
        public IntPtr Device, WParam;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct RawDeviceListEntry
    {
        public IntPtr Device;
        public uint Type;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct LinkNode
    {
        public ushort Usage, Page, Parent, Children, NextSibling, FirstChild;
        public uint Flags;
        public IntPtr Context;
    }

    [StructLayout(LayoutKind.Explicit, Size = 72)]
    private struct ValueCaps
    {
        [FieldOffset(32)] public uint UnitsExponent;
        [FieldOffset(36)] public uint Units;
        [FieldOffset(40)] public int LogicalMin;
        [FieldOffset(44)] public int LogicalMax;
        [FieldOffset(48)] public int PhysicalMin;
        [FieldOffset(52)] public int PhysicalMax;
    }

    private struct Contact
    {
        public uint Id;
        public double X, Y;
    }

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool RegisterRawInputDevices(RawDevice[] devices, uint count, uint size);
    [DllImport("user32.dll")]
    private static extern uint GetRawInputData(IntPtr input, uint command, IntPtr data, ref uint size, uint headerSize);
    [DllImport("user32.dll")]
    private static extern uint GetRawInputDeviceList([Out] RawDeviceListEntry[] devices, ref uint count, uint size);
    [DllImport("user32.dll", EntryPoint = "GetRawInputDeviceInfoW")]
    private static extern uint GetRawInputDeviceInfo(IntPtr device, uint command, IntPtr data, ref uint size);
    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();
    [DllImport("hid.dll")]
    private static extern int HidP_GetLinkCollectionNodes([Out] LinkNode[] nodes, ref uint count, IntPtr data);
    [DllImport("hid.dll")]
    private static extern int HidP_GetUsageValue(int type, ushort page, ushort link, ushort usage,
        out uint value, IntPtr data, IntPtr report, uint length);
    [DllImport("hid.dll")]
    private static extern int HidP_GetUsages(int type, ushort page, ushort link, [Out] ushort[] usages,
        ref uint count, IntPtr data, IntPtr report, uint length);
    [DllImport("hid.dll")]
    private static extern int HidP_GetSpecificValueCaps(int type, ushort page, ushort link, ushort usage,
        [Out] ValueCaps[] caps, ref ushort count, IntPtr data);

    private sealed class Device : IDisposable
    {
        private IntPtr descriptor;
        private readonly List<ushort> fingers = new List<ushort>();
        private readonly ushort[] usages = new ushort[32];
        private int remaining;
        private ValueCaps xCaps, yCaps;
        private double yRatio;
        private readonly List<Contact> frame = new List<Contact>();
        public bool HasMotion { get; private set; }
        public int ActiveCount { get { return frame.Count; } }
        public uint FirstId { get { return frame[0].Id; } }
        public uint SecondId { get { return frame[1].Id; } }
        public double X { get { return (frame[0].X + frame[1].X) / 2; } }
        public double Y { get { return (frame[0].Y + frame[1].Y) / 2; } }
        public double Spread { get { double dx = frame[0].X - frame[1].X, dy = frame[0].Y - frame[1].Y; return Math.Sqrt(dx * dx + dy * dy); } }
        public int FingerSlots { get { return fingers.Count; } }

        public Device(IntPtr device)
        {
            uint size = 0;
            GetRawInputDeviceInfo(device, PreparsedData, IntPtr.Zero, ref size);
            if (size == 0 || size > 65536) return;
            descriptor = Marshal.AllocHGlobal((int)size);
            if (GetRawInputDeviceInfo(device, PreparsedData, descriptor, ref size) == uint.MaxValue) return;
            // Allow the HID parser to size the collection array if needed.
            uint count = 64;
            LinkNode[] nodes = new LinkNode[count];
            int result = HidP_GetLinkCollectionNodes(nodes, ref count, descriptor);
            if (result != HidSuccess && count > nodes.Length && count < 1024)
            {
                nodes = new LinkNode[count];
                result = HidP_GetLinkCollectionNodes(nodes, ref count, descriptor);
            }
            if (result != HidSuccess) return;
            if (nodes[0].Page != Digitizer || nodes[0].Usage != 0x05) return;
            for (ushort i = 1; i < count; i++)
                if (nodes[i].Page == Digitizer && nodes[i].Usage == 0x22 && (nodes[i].Flags & 0x100) == 0)
                    fingers.Add(i);
            if (fingers.Count == 0) return;
            HasMotion = ReadCaps(fingers[0], 0x30, out xCaps) && ReadCaps(fingers[0], 0x31, out yCaps);
            double xRange = xCaps.PhysicalMax - xCaps.PhysicalMin, yRange = yCaps.PhysicalMax - yCaps.PhysicalMin;
            yRatio = xRange > 0 && yRange > 0 && xCaps.Units == yCaps.Units && xCaps.UnitsExponent == yCaps.UnitsExponent
                ? yRange / xRange : 0.65;
        }

        private bool ReadCaps(ushort finger, ushort usage, out ValueCaps result)
        {
            var caps = new ValueCaps[8];
            ushort count = (ushort)caps.Length;
            int status = HidP_GetSpecificValueCaps(0, 1, finger, usage, caps, ref count, descriptor);
            result = caps[0];
            return status == HidSuccess && count > 0 && result.LogicalMax > result.LogicalMin;
        }

        public bool Read(IntPtr report, uint length)
        {
            uint count;
            if (!HasMotion || HidP_GetUsageValue(0, Digitizer, 0, 0x54,
                out count, descriptor, report, length) != HidSuccess || count > 16) return false;

            if (count > 0 || remaining == 0) { remaining = (int)count; frame.Clear(); }
            // Hybrid reports put the full count on their first packet and zero
            // on continuation packets. Complete the frame before counting tips.
            foreach (ushort finger in fingers)
            {
                if (remaining == 0) break;
                uint id;
                if (HidP_GetUsageValue(0, Digitizer, finger, 0x51, out id, descriptor, report, length) != HidSuccess) continue;
                uint usageCount = (uint)usages.Length;
                if (HidP_GetUsages(0, Digitizer, finger, usages, ref usageCount, descriptor, report, length) != HidSuccess) continue;
                bool tip = false, confident = false;
                for (int i = 0; i < usageCount; i++)
                {
                    if (usages[i] == 0x42) tip = true;
                    if (usages[i] == 0x47) confident = true;
                }
                uint x, y;
                if (tip && confident && HidP_GetUsageValue(0, 1, finger, 0x30, out x, descriptor, report, length) == HidSuccess &&
                    HidP_GetUsageValue(0, 1, finger, 0x31, out y, descriptor, report, length) == HidSuccess)
                {
                    frame.Add(new Contact { Id = id,
                        X = ((double)x - xCaps.LogicalMin) / (xCaps.LogicalMax - xCaps.LogicalMin),
                        Y = ((double)y - yCaps.LogicalMin) / (yCaps.LogicalMax - yCaps.LogicalMin) * yRatio });
                }
                remaining--;
            }
            if (remaining != 0) return false;
            frame.Sort((a, b) => a.Id.CompareTo(b.Id));
            return true;
        }

        public void Dispose()
        {
            if (descriptor != IntPtr.Zero) Marshal.FreeHGlobal(descriptor);
            descriptor = IntPtr.Zero;
        }
    }

    private sealed class InputWindow : NativeWindow, IDisposable
    {
        private readonly IntPtr calendar;
        private readonly Dictionary<IntPtr, Device> devices = new Dictionary<IntPtr, Device>();
        private Device activeDevice;
        private uint firstId, secondId;
        private double startX, startY, startSpread, lastDx, lastDy, lastPinch;
        public InputWindow(IntPtr calendarWindow)
        {
            calendar = calendarWindow;
            CreateHandle(new CreateParams { Parent = new IntPtr(-3) }); // HWND_MESSAGE
            RawDevice device = new RawDevice { UsagePage = Digitizer, Usage = 0x05, Flags = 0x2100, Window = Handle };
            if (!RegisterRawInputDevices(new[] { device }, 1, (uint)Marshal.SizeOf(typeof(RawDevice))))
                throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
        }

        private void Send(string phase) { Console.WriteLine(phase); Console.Out.Flush(); }

        protected override void WndProc(ref Message message)
        {
            if (message.Msg == 0x00FE && message.WParam.ToInt64() == 2) // GIDC_REMOVAL
            {
                Device removed;
                if (devices.TryGetValue(message.LParam, out removed))
                {
                    removed.Dispose(); devices.Remove(message.LParam);
                    if (activeDevice == removed) { activeDevice = null; Send("cancel"); }
                }
            }
            if (message.Msg == 0x00FF)
            {
                if (GetForegroundWindow() == calendar) ReadInput(message.LParam);
                else if (activeDevice != null || devices.Count != 0)
                {
                    if (activeDevice != null) Send("cancel");
                    activeDevice = null;
                    foreach (Device device in devices.Values) device.Dispose();
                    devices.Clear();
                }
            }
            base.WndProc(ref message);
        }

        private void ReadInput(IntPtr input)
        {
            uint size = 0, headerSize = (uint)Marshal.SizeOf(typeof(RawHeader));
            GetRawInputData(input, RawInput, IntPtr.Zero, ref size, headerSize);
            if (size < headerSize + 8 || size > 65536) return;
            IntPtr data = Marshal.AllocHGlobal((int)size);
            try
            {
                if (GetRawInputData(input, RawInput, data, ref size, headerSize) != size) return;
                RawHeader header = (RawHeader)Marshal.PtrToStructure(data, typeof(RawHeader));
                if (header.Type != 2) return; // RIM_TYPEHID
                int length = Marshal.ReadInt32(data, (int)headerSize);
                int count = Marshal.ReadInt32(data, (int)headerSize + 4);
                if (length <= 0 || count <= 0 || (long)length * count > size - headerSize - 8) return;
                Device device;
                if (!devices.TryGetValue(header.Device, out device))
                {
                    device = new Device(header.Device);
                    devices.Add(header.Device, device);
                }
                for (int i = 0; i < count; i++)
                {
                    if (device.Read(IntPtr.Add(data, (int)headerSize + 8 + i * length), (uint)length)) UpdateGesture(device);
                }
            }
            finally { Marshal.FreeHGlobal(data); }
        }

        private void UpdateGesture(Device device)
        {
            if (activeDevice != null && activeDevice != device) return;
            if (activeDevice == device && (device.ActiveCount != 2 || device.FirstId != firstId || device.SecondId != secondId))
            {
                Send(device.ActiveCount > 2 ? "abort" : "release");
                activeDevice = null;
            }
            if (device.ActiveCount != 2) return;
            if (activeDevice == null)
            {
                activeDevice = device;
                firstId = device.FirstId; secondId = device.SecondId;
                startX = device.X; startY = device.Y; startSpread = device.Spread;
                lastDx = lastDy = lastPinch = 0;
                Send("begin");
                return;
            }
            double dx = startX - device.X, dy = startY - device.Y, pinch = Math.Abs(device.Spread - startSpread);
            if (dx == lastDx && dy == lastDy && pinch == lastPinch) return;
            lastDx = dx; lastDy = dy; lastPinch = pinch;
            Send(string.Format(CultureInfo.InvariantCulture, "move {0:F6} {1:F6} {2:F6}", dx, dy, pinch));
        }

        public void Dispose()
        {
            foreach (Device device in devices.Values) device.Dispose();
            DestroyHandle();
        }
    }

    [STAThread]
    private static void Main(string[] args)
    {
        if (args.Length != 1) return;
        if (args[0] == "--probe")
        {
            uint count = 0, size = (uint)Marshal.SizeOf(typeof(RawDeviceListEntry));
            GetRawInputDeviceList(null, ref count, size);
            var devices = new RawDeviceListEntry[count];
            if (GetRawInputDeviceList(devices, ref count, size) == uint.MaxValue) return;
            foreach (var item in devices)
            {
                if (item.Type != 2) continue;
                using (var device = new Device(item.Device))
                    if (device.FingerSlots > 0) Console.WriteLine("touchpad finger slots: " + device.FingerSlots + ", motion: " + device.HasMotion);
            }
            return;
        }
        long calendar;
        if (!long.TryParse(args[0], out calendar)) return;
        try
        {
            // The pipe closes when Electron exits, including an abnormal exit.
            Thread watchdog = new Thread(() => { while (Console.ReadLine() != null) {} Environment.Exit(0); });
            watchdog.IsBackground = true;
            watchdog.Start();
            using (var window = new InputWindow(new IntPtr(calendar)))
            {
                Console.WriteLine("ready"); Console.Out.Flush();
                Application.Run();
            }
        }
        catch (Exception ex) { Console.Error.WriteLine(ex.Message); Environment.ExitCode = 1; }
    }
}
