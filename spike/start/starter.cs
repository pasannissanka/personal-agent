// The smallest starter: a program without a window that runs the probe beside it, also as a service.
using System;
using System.Diagnostics;
using System.IO;
using System.ServiceProcess;

class Starter : ServiceBase
{
    static Process Start(string[] a)
    {
        var dir = AppDomain.CurrentDomain.BaseDirectory;
        var info = new ProcessStartInfo(Path.Combine(dir, "probe.exe"), a[1] + " " + a[2] + " " + a[3]);
        info.UseShellExecute = false;
        info.CreateNoWindow = true;
        return Process.Start(info);
    }
    readonly string[] args;
    Process child;
    Starter(string[] a) { args = a; }
    protected override void OnStart(string[] _) { child = Start(args); }
    protected override void OnStop() { child.Kill(); }

    static int Main(string[] a)
    {
        if (a[0] == "service") { Run(new Starter(a)); return 0; }
        using (var p = Start(a)) { p.WaitForExit(); return p.ExitCode; }
    }
}
