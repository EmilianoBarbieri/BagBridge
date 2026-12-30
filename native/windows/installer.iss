; BagBridge installer (Inno Setup 6), built by scripts/build_windows.ps1
#define App "BagBridge"
[Setup]
AppId=EmilianoBarbieri.{#App}
AppName={#App}
AppVersion={#Version}
AppPublisher=Emiliano Barbieri
AppPublisherURL=https://github.com/EmilianoBarbieri/BagBridge
DefaultDirName={autopf}\{#App}
DisableProgramGroupPage=yes
DisableDirPage=auto
DisableReadyPage=yes
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0.17763
PrivilegesRequired=admin
PrivilegesRequiredOverridesAllowed=commandline
AppMutex={#App}_Running
SetupIconFile={#App}.ico
UninstallDisplayIcon={app}\{#App}.exe
UninstallDisplayName={#App}
WizardStyle=modern
OutputBaseFilename={#App}_Setup_x64_v{#Version}
Compression=lzma2/normal
LZMANumBlockThreads=4
SolidCompression=no

[Languages]
Name: "it"; MessagesFile: "compiler:Languages\Italian.isl"
Name: "en"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"

; files of an older version, the .bat one included
[InstallDelete]
Type: filesandordirs; Name: "{app}\app"
Type: filesandordirs; Name: "{app}\python"
Type: files; Name: "{app}\{#App}.bat"

[Files]
Source: "{#SourceTree}\*"; DestDir: "{app}"; Flags: recursesubdirs createallsubdirs ignoreversion

[Icons]
Name: "{autoprograms}\{#App}"; Filename: "{app}\{#App}.exe"; AppUserModelID: "EmilianoBarbieri.{#App}"
Name: "{autodesktop}\{#App}"; Filename: "{app}\{#App}.exe"; AppUserModelID: "EmilianoBarbieri.{#App}"; Tasks: desktopicon

[Run]
Filename: "{app}\{#App}.exe"; Description: "{cm:LaunchProgram,{#App}}"; Flags: nowait postinstall skipifsilent
