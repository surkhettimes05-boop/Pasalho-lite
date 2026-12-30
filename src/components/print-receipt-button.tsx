"use client";

import { useState } from "react";
import { requestPrint } from "@/app/(app)/pos/actions";

export function PrintReceiptButton({saleId}:{saleId:string}) {
  const [printing,setPrinting]=useState(false);
  const [error,setError]=useState(false);
  async function print() {
    setPrinting(true);
    setError(false);
    try {
      const duplicate=await requestPrint(saleId);
      if(!duplicate) document.body.classList.add("original-print");
      window.print();
    } catch { setError(true); }
    finally { document.body.classList.remove("original-print"); setPrinting(false); }
  }
  return <>
    <button className="secondary-light-button no-print" type="button" disabled={printing} onClick={print}>
      Print receipt
    </button>
    {error && <span role="alert">Printing failed. The sale is saved. Retry from this receipt.</span>}
  </>;
}
