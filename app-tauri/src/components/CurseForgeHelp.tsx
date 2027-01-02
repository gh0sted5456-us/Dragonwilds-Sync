export function CurseForgeHelp({onOpen}:{onOpen:(url:string)=>Promise<void>}) {
  return <>
    <p>A key adds live CurseForge search to the catalog. You can always use the in-app browser without one.</p>
    <p>Sign in to the developer console and copy a key with Dragonwilds access. If you need approval, use the{" "}
      <button type="button" className="text-amber-200 hover:underline"
        onClick={()=>void onOpen("https://forms.monday.com/forms/dce5ccb7afda9a1c21dab1a1aa1d84eb?r=use1")}>CurseForge application form</button>.
      Return here when you have your key.</p>
  </>;
}
