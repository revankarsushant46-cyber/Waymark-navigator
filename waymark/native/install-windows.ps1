# Run manually with Windows PowerShell 5.1 (no admin). Do not run on untrusted source.
param(
 [Parameter(Mandatory=$true)][ValidatePattern('^[a-p]{32}$')][string]$ExtensionId,
 [Parameter(Mandatory=$true)][ValidatePattern('^http://127\.0\.0\.1:[1-9][0-9]{3,4}$')][string]$OwnedOrigin,
 [ValidateSet("Edge","Chrome","Both")][string]$Browser="Edge",
 [switch]$PrepareOnly,
 [string]$OutputDirectory
)
$ErrorActionPreference="Stop"
$Error.Clear()
$uri=[Uri]$OwnedOrigin
if($uri.Port -lt 1024 -or $uri.Port -gt 65535){throw "Use an explicit high loopback port."}
$node=(Get-Command node.exe -ErrorAction Stop).Source
$hostScript=Join-Path $PSScriptRoot "host.mjs"
if(!(Test-Path $hostScript -PathType Leaf)){throw "Missing host source. Keep the complete Waymark runner checkout."}
$root=Join-Path $env:LOCALAPPDATA "WaymarkNavigator\NativeHost-0.8"
if($PrepareOnly){if(!$OutputDirectory){throw "PrepareOnly requires a new OutputDirectory."};$root=$OutputDirectory}
elseif($OutputDirectory){throw "OutputDirectory is only for PrepareOnly."}
if(Test-Path $root){throw "Host folder already exists. Use uninstall instructions before reinstalling."}
$targets=@()
if($Browser -in @("Edge","Both")){$targets+="HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\com.waymark.navigator"}
if($Browser -in @("Chrome","Both")){$targets+="HKCU:\Software\Google\Chrome\NativeMessagingHosts\com.waymark.navigator"}
if(!$PrepareOnly){foreach($key in $targets){if(Test-Path $key){throw "A Waymark host is already registered: $key. Remove the previous registration explicitly."}}}
New-Item -ItemType Directory -Path $root | Out-Null
$config=Join-Path $root "owned-fixture.json"
$exe=Join-Path $root "waymark-native.exe"
$manifest=Join-Path $root "com.waymark.navigator.json"
$encoding=New-Object System.Text.UTF8Encoding($false)
$origin="chrome-extension://$ExtensionId/"
$c=@{schema="waymark.native-config";version=1;extensionOrigin=$origin;ownedOrigins=@($OwnedOrigin)}
[IO.File]::WriteAllText($config,($c|ConvertTo-Json -Depth 4 -Compress),$encoding)
# Compile a tiny launcher that relays only framed binary stdio, not shell commands.
$nodeLiteral=ConvertTo-Json -InputObject ([string]$node) -Compress
$hostLiteral=ConvertTo-Json -InputObject ([string]$hostScript) -Compress
$configLiteral=ConvertTo-Json -InputObject ([string]$config) -Compress
$originLiteral=ConvertTo-Json -InputObject ([string]$origin) -Compress
$src=@"
using System;
using System.Diagnostics;
using System.IO;
using System.Threading.Tasks;
public class WaymarkNative {
 static string Q(string s) { return "\"" + s + "\""; }
 public static int Main(string[] args) {
  if(args.Length<1 || args[0]!=$originLiteral) return 2;
  var p=new Process();
  p.StartInfo.FileName=$nodeLiteral;
  p.StartInfo.Arguments=Q($hostLiteral)+" "+Q($configLiteral)+" "+Q(args[0]);
  p.StartInfo.UseShellExecute=false;
  p.StartInfo.CreateNoWindow=true;
  p.StartInfo.RedirectStandardInput=true;
  p.StartInfo.RedirectStandardOutput=true;
  p.StartInfo.RedirectStandardError=true;
  try {
   p.Start();
   Task.Run(()=>{try { Console.OpenStandardInput().CopyTo(p.StandardInput.BaseStream); } catch {} finally { try {p.StandardInput.Close();} catch {} }});
   var output=Task.Run(()=>{try {p.StandardOutput.BaseStream.CopyTo(Console.OpenStandardOutput());} catch {try{p.Kill();}catch{}}});
   Task.Run(()=>{try {p.StandardError.BaseStream.CopyTo(Console.OpenStandardError());} catch {}});
   if(!p.WaitForExit(55000)){try{p.Kill();}catch{}return 3;}
   output.Wait(2000);return p.ExitCode;
  } catch {try{if(!p.HasExited)p.Kill();}catch{}return 3;}
 }
}
"@
Add-Type -TypeDefinition $src -OutputAssembly $exe -OutputType ConsoleApplication
$m=@{name="com.waymark.navigator";description="Waymark explicitly owned local fixture runner";path=$exe;type="stdio";allowed_origins=@($origin)}
[IO.File]::WriteAllText($manifest,($m|ConvertTo-Json -Depth 4 -Compress),$encoding)
if($PrepareOnly){Write-Host "Prepared launcher only; no registry writes."}
else{foreach($key in $targets){New-Item -Path $key -Force|Out-Null;Set-Item -Path $key -Value $manifest}
Write-Host "Registered only $origin for owned fixture $OwnedOrigin. No browser or network request started."}
