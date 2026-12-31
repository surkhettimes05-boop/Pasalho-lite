"use client";
import { useState } from "react";
export function CopyLink({ url }: { url: string }) {
  const [message, setMessage] = useState("");
  return (
    <>
      <button
        className="primary-button"
        type="button"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(url);
            setMessage("Copied");
          } catch {
            setMessage("Press and hold the link above to copy it.");
          }
        }}
      >
        Copy link
      </button>{" "}
      <span role="status">{message}</span>
    </>
  );
}
