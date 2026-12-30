"use client";

import { useState } from "react";

const units = [1000,500,100,50,20,10,5,2,1];

export function CashCount() {
  const [counting,setCounting] = useState(false);
  const [pieces,setPieces] = useState<Record<number,string>>({});
  const total = units.reduce((sum, unit) => sum + unit * Number(pieces[unit] || 0), 0);
  return <div className="span-2">
    <label><input type="checkbox" checked={counting}
      onChange={e=>setCounting(e.target.checked)} /> Count cash by denomination</label>
    {counting ? <>
      <div className="form-grid">{units.map(unit=><label key={unit}>
        Rs {unit} × pieces
        <input type="number" name={`pieces_${unit}`} min="0" max="999999" step="1"
          placeholder="0" value={pieces[unit] ?? ""}
          onChange={e=>setPieces({...pieces,[unit]:e.target.value})} />
      </label>)}</div>
      <input type="hidden" name="counting" value="yes" />
      <input type="hidden" name="actualCash" value={total} />
      <strong aria-live="polite">Counted Rs {total.toFixed(2)}</strong>
    </> : <label>Actual physical cash (Rs)
      <input name="actualCash" inputMode="decimal" required />
    </label>}
  </div>;
}
