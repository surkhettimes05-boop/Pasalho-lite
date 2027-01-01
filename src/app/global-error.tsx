"use client";

import { useEffect, useState } from "react";

export default function GlobalError({error}: {error: Error & {digest?: string}}) {
  const [checking,setChecking] = useState(true);
  const [ready,setReady] = useState(false);
  useEffect(() => {
    let active = true;
    async function verify() {
      try {
        const result = await fetch("/api/health",{cache:"no-store",signal:AbortSignal.timeout(6000)});
        if (result.ok && (await result.json()).database === "ok" && active) setReady(true);
      } catch {
        // Even when offline, the full-page recovery links below work after reconnecting.
      } finally {
        if(active)setChecking(false);
      }
    }
    void verify();
    return ()=>{active=false};
  },[]);
  return (
    <html lang="en">
      <body style={{margin:0,background:"#f5f7f5",color:"#153c30",font:"16px/1.5 system-ui"}}>
        <main style={{maxWidth:420,margin:"12vh auto",padding:24}}>
          <small>PASALHO LITE · PRACTICE</small>
          <h1 style={{fontSize:25}}>Let’s reopen the store</h1>
          <p role="status">{checking?"Checking the connection…":ready?"The store is reachable. Open a fresh page to continue.":"The demo may be restarting or offline. Reconnect and open sign-in."}</p>
          <p>If you just submitted a sale or payment, check its receipt or transfer history before trying again.</p>
          <a style={{display:"block",borderRadius:10,padding:14,background:"#145c3b",color:"white",textAlign:"center"}} href="/login">Open sign-in</a>
          <p><a href="/practice">Return to practice</a></p>
          {error.digest && /^[0-9]{1,20}$/.test(error.digest) && <small>Reference {error.digest}</small>}
        </main>
      </body>
    </html>
  );
}
