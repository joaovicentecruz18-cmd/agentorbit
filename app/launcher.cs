// AgentOrbit.exe: lançador sem janela de console. Roda `node src\cli\main.ts app` a partir da
// pasta onde o .exe está e mostra um aviso se algo der errado (Node ausente, porta ocupada...).
// Compilado pelo `agentorbit app-install` com o csc do .NET Framework que vem no Windows.
using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Text;
using System.Windows.Forms;

[assembly: AssemblyTitle("AgentOrbit")]
[assembly: AssemblyProduct("AgentOrbit")]
[assembly: AssemblyDescription("Observatório 3D dos agentes do Claude Code")]
[assembly: AssemblyVersion("1.0.0.0")]

static class Launcher
{
    const string Title = "AgentOrbit";

    [STAThread]
    static int Main()
    {
        string root = AppDomain.CurrentDomain.BaseDirectory;
        string entry = Path.Combine(root, "src", "cli", "main.ts");
        if (!File.Exists(entry))
        {
            Warn("Não achei " + entry + ".\n\nO AgentOrbit.exe precisa ficar na pasta do projeto AgentOrbit.");
            return 1;
        }
        string node = FindNode();
        if (node == null)
        {
            Warn("Node.js não encontrado.\n\nInstale o Node.js 24 ou mais novo (nodejs.org) e abra de novo.");
            return 1;
        }

        var psi = new ProcessStartInfo(node, "\"" + entry + "\" app")
        {
            WorkingDirectory = root,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardErrorEncoding = Encoding.UTF8,
            StandardOutputEncoding = Encoding.UTF8,
        };
        var errors = new StringBuilder();
        try
        {
            using (var p = new Process { StartInfo = psi })
            {
                p.ErrorDataReceived += (s, e) => { if (e.Data != null) lock (errors) errors.AppendLine(e.Data); };
                p.OutputDataReceived += (s, e) => { };
                p.Start();
                p.BeginErrorReadLine();
                p.BeginOutputReadLine();
                p.WaitForExit();
                if (p.ExitCode != 0)
                {
                    string msg = errors.ToString().Trim();
                    if (msg.Length > 1500) msg = msg.Substring(0, 1500) + "…";
                    Warn(msg.Length > 0 ? msg : "O AgentOrbit encerrou com erro (código " + p.ExitCode + ").");
                }
                return p.ExitCode;
            }
        }
        catch (Exception ex)
        {
            Warn("Não consegui iniciar o Node.js (" + node + "):\n" + ex.Message);
            return 1;
        }
    }

    static string FindNode()
    {
        string path = Environment.GetEnvironmentVariable("PATH") ?? "";
        foreach (string dir in path.Split(Path.PathSeparator))
        {
            try
            {
                string candidate = Path.Combine(dir.Trim().Trim('"'), "node.exe");
                if (File.Exists(candidate)) return candidate;
            }
            catch (ArgumentException) { }
        }
        foreach (string pf in new[] { "ProgramFiles", "ProgramW6432", "LOCALAPPDATA" })
        {
            string baseDir = Environment.GetEnvironmentVariable(pf);
            if (string.IsNullOrEmpty(baseDir)) continue;
            string candidate = pf == "LOCALAPPDATA"
                ? Path.Combine(baseDir, "Programs", "nodejs", "node.exe")
                : Path.Combine(baseDir, "nodejs", "node.exe");
            if (File.Exists(candidate)) return candidate;
        }
        return null;
    }

    static void Warn(string message)
    {
        MessageBox.Show(message, Title, MessageBoxButtons.OK, MessageBoxIcon.Warning);
    }
}
