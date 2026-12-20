param(
    [Parameter(Mandatory = $true)][string]$IconPath,
    [switch]$InvalidateIconCache
)

$ErrorActionPreference = 'Stop'
$resolvedIconPath = (Resolve-Path -LiteralPath $IconPath).Path
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class CalenderShellIcon {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public struct FileInfo {
        public IntPtr icon;
        public int iconIndex;
        public uint attributes;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string displayName;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 80)] public string typeName;
    }
    [DllImport("shell32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    public static extern IntPtr SHGetFileInfoW(string path, uint attributes, out FileInfo info, uint size, uint flags);
    [DllImport("shell32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    public static extern void SHUpdateImageW(string path, int iconIndex, uint flags, int imageIndex);
    [DllImport("shell32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    public static extern void SHChangeNotify(uint eventId, uint flags, string item1, IntPtr item2);
    public static void Refresh(string path) {
        // exe 的默认资源图标位于索引 0；分别刷新大、小图标的系统映像列表。
        foreach (uint flags in new uint[] { 0x4000, 0x4001 }) {
            FileInfo info;
            if (SHGetFileInfoW(path, 0, out info, (uint)Marshal.SizeOf(typeof(FileInfo)), flags) != IntPtr.Zero) {
                SHUpdateImageW(path, 0, 0, info.iconIndex);
            }
        }
    }
}
'@

# 只通知这个 exe 及其所在文件夹更新，不删除全局图标缓存或重启资源管理器。
[CalenderShellIcon]::Refresh($resolvedIconPath)
[CalenderShellIcon]::SHChangeNotify(0x00002000, 0x2005, $resolvedIconPath, [IntPtr]::Zero)
[CalenderShellIcon]::SHChangeNotify(0x00001000, 0x2005, (Split-Path -LiteralPath $resolvedIconPath), [IntPtr]::Zero)
if ($InvalidateIconCache) {
    # 同一路径的 exe 可能仍沿用进程内旧图标；使其缓存失效，无需删除缓存文件。
    [CalenderShellIcon]::SHChangeNotify(0x08000000, 0x3000, $null, [IntPtr]::Zero)
}
