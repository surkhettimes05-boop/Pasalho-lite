"use client";
import {useFormStatus} from "react-dom";
export function Submit({label}:{label:string}){
 const {pending}=useFormStatus();
 return <button type="submit" disabled={pending}>{pending?"Processing…":label}</button>
}
