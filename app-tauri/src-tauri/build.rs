fn main() {
    // Both platforms expose the bundled editor version and release feed.
    // Only Windows compiles the .NET Framework authoring host.
    println!("cargo:rerun-if-changed=tools/editor/Updates.cs");
    let info = std::fs::read_to_string("tools/editor/Updates.cs")
        .expect("Failed to read tools/editor/Updates.cs");
    let value = |key: &str| {
        info.split_once(key)
            .unwrap_or_else(|| panic!("Missing {key} in tools/editor/Updates.cs"))
            .1
            .split('"')
            .next()
            .unwrap_or_else(|| panic!("Unterminated value for {key} in tools/editor/Updates.cs"))
    };
    let version = value("AssemblyVersion(\"");
    println!(
        "cargo:rustc-env=FOMOD_VERSION={}",
        version.strip_suffix(".0").unwrap_or(version)
    );
    println!(
        "cargo:rustc-env=FOMOD_REPOSITORY={}",
        value("const string Repository=\"")
    );
    #[cfg(windows)]
    {
        use std::{path::PathBuf, process::Command};
        const EDITOR_FILES: &[&str] = &[
            "AppData", "Archives", "BuilderCatalog", "CurseForge", "Demo",
            "Detect", "Flow", "GitHub", "Import", "Index", "Launchers", "Nexus",
            "Package", "Updates", "Workspace",
        ];
        for name in EDITOR_FILES {
            println!("cargo:rerun-if-changed=tools/editor/{name}.cs");
        }
        println!("cargo:rerun-if-changed=tools/editor/Stores.launcher.xml");
        println!("cargo:rerun-if-changed=tools/editor/Assets/FOMOD-Builder.ico");
        println!("cargo:rerun-if-changed=../license-jonesing4space.txt");
        println!("cargo:rerun-if-changed=tools/SyncBuilder.cs");
        let fx = PathBuf::from(std::env::var_os("SystemRoot").expect("Missing SystemRoot"))
            .join(r"Microsoft.NET\Framework64\v4.0.30319");
        let out = PathBuf::from(std::env::var_os("OUT_DIR").expect("Missing OUT_DIR")).join("SyncBuilder.exe");
        let status = Command::new(fx.join("csc.exe"))
            .arg(format!("/out:{}", out.display()))
            .args([
                "/nologo",
                "/optimize+",
                "/target:exe",
                "/nowarn:0649",
                r"/win32icon:tools\editor\Assets\FOMOD-Builder.ico",
                "/define:SYNC_HEADLESS",
                r"/resource:tools\editor\Stores.launcher.xml,Stores.launcher.xml",
                r"/resource:..\license-jonesing4space.txt,license-jonesing4space.txt",
                "/r:Microsoft.CSharp.dll,System.Drawing.dll,System.Web.Extensions.dll,WindowsBase.dll,PresentationCore.dll,PresentationFramework.dll,System.Xaml.dll,System.IO.Compression.dll,System.IO.Compression.FileSystem.dll,System.Windows.Forms.dll,System.Xml.Linq.dll",
            ])
            .arg(format!("/lib:{}", fx.join("WPF").display()))
            .args(EDITOR_FILES.iter().map(|name| format!(r"tools\editor\{name}.cs")))
            .arg(r"tools\SyncBuilder.cs")
            .status()
            .expect("The FOMOD integration requires .NET Framework 4.8.");
        assert!(status.success(), "FOMOD integration did not compile");
    }
    tauri_build::build()
}
