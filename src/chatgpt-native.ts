/** Native ChatGPT file-parameter intake. No arbitrary URLs or model-visible base64.
 * Each file remains private, owner-scoped and draft-only after import.
 */
import type {Env} from "./env.ts";
import {createUpload,extensionOf,handleUploadPut,looksLike,uploadStatusForOwner,readUpload,type UploadExt} from "./upload.ts";

export interface ChatGPTFile {
  download_url:string;
  file_id:string;
  mime_type?:string;
  file_name?:string;
}
export interface NativeMediaImport {
  reference:string;
  filename:string;
  bytes:number;
  sha256:string;
  status:"stored";
}
const ATTACHMENT_ERRORS = {
  file_identifier: "ChatGPT did not supply an authorized file identifier. Use secure browser upload.",
  download_address: "ChatGPT did not supply a valid downloadable file address. Use secure browser upload.",
  download_origin: "Unsupported ChatGPT file download origin. Use secure browser upload.",
  download_redirect: "ChatGPT file download redirected; refusing to follow it.",
  download_unavailable: "ChatGPT file was unavailable. Use secure browser upload.",
  download_failed: "ChatGPT file download failed. Use secure browser upload.",
  media_metadata: "ChatGPT file name or type was invalid. Only JPG, PNG, GIF and MP4 files can be imported.",
  media_type_mismatch: "ChatGPT file type disagrees with its extension.",
  media_size: "ChatGPT attachment exceeds the allowed media size or has an invalid Content-Length.",
  media_empty: "ChatGPT attachment contained no file bytes.",
  media_length: "ChatGPT attachment did not match its declared length.",
  media_format: "ChatGPT attachment is incomplete or does not match an allowed media format.",
  upload_reservation_failed: "GS Poster could not reserve private storage for the attachment.",
} as const;

export type NativeAttachmentFailure = keyof typeof ATTACHMENT_ERRORS;

export class NativeAttachmentError extends Error {
  readonly code:NativeAttachmentFailure;

  constructor(code:NativeAttachmentFailure) {
    super(ATTACHMENT_ERRORS[code]);
    this.code=code;
  }
}

/** A post-write failure must preserve a recovery reference for the owner. */
export class NativeMediaImportError extends Error{
  readonly reference:string;
  readonly storage_state:"unconfirmed";
  constructor(message:string,reference:string,storage_state:"unconfirmed"){
    super(message);
    this.reference=reference;
    this.storage_state=storage_state;
  }
}

const MIME:Record<UploadExt,string>={
  jpg:"image/jpeg",jpeg:"image/jpeg",png:"image/png",gif:"image/gif",mp4:"video/mp4",
};
const MIME_EXTENSION:Record<string,string>={
  "image/jpeg":"jpg","image/png":"png","image/gif":"gif","video/mp4":"mp4",
};
const IMAGE_LIMIT = 10 * 1024 * 1024;
const VIDEO_LIMIT = 20_000_000;
const SIGNATURE_FORMATS = ["png", "jpg", "gif", "mp4"] as const;

/** Reject recognizable truncated containers, not merely magic bytes. A genuine
 * original-file digest is checked separately during live acceptance.
 */
export function completeMedia(ext:UploadExt, bytes:Uint8Array):boolean{
  const n=bytes.length;
  if(!looksLike(ext,bytes.subarray(0,Math.min(16,n))))return false;
  if(ext==="jpg"||ext==="jpeg")
    return n>=16&&bytes[n-2]===0xff&&bytes[n-1]===0xd9;
  if(ext==="gif")
    return n>=14&&bytes[n-1]===0x3b;
  const read32=(i:number)=>((bytes[i]*0x1000000)+(bytes[i+1]<<16)+(bytes[i+2]<<8)+bytes[i+3])>>>0;
  if(ext==="png"){
    if(n<45||read32(8)!==13||String.fromCharCode(...bytes.subarray(12,16))!=="IHDR")return false;
    let offset=8,ended=false;
    while(offset+12<=n){
      const size=read32(offset);
      if(size>n-offset-12)return false;
      const tag=String.fromCharCode(...bytes.subarray(offset+4,offset+8));
      offset+=12+size;
      if(tag==="IEND"){
        ended=size===0&&offset===n;
        break;
      }
    }
    return ended;
  }
  // MP4: walk complete top-level boxes; require ftyp, video data and metadata.
  if(n<24)return false;
  let offset=0,ftyp=false,meta=false,media=false;
  while(offset+8<=n){
    let size=read32(offset);
    const box=String.fromCharCode(...bytes.subarray(offset+4,offset+8));
    let header=8;
    if(size===1){
      if(offset+16>n)return false;
      const hi=read32(offset+8),lo=read32(offset+12);
      const length=hi*0x100000000+lo;
      if(!Number.isSafeInteger(length))return false;
      size=length;header=16;
    }else if(size===0)size=n-offset;
    if(size<header||size>n-offset)return false;
    if(box==="ftyp")ftyp=true;
    if(box==="moov"||box==="moof")meta=true;
    if(box==="mdat"&&size>header)media=true;
    offset+=size;
  }
  return offset===n&&ftyp&&meta&&media;
}

/** An explicit provider allowlist keeps this tool from becoming a server-side URL fetcher. */
export function validateChatGPTFile(input:ChatGPTFile):{url:string;filename:string|null;ext:UploadExt|null;limit:number}{
  if(!input||typeof input.file_id!=="string"||!/^file[-_][a-z0-9_-]+$/i.test(input.file_id)||
     input.file_id.length>256)
    throw new NativeAttachmentError("file_identifier");
  if(typeof input.download_url!=="string"||input.download_url.length>8192)
    throw new NativeAttachmentError("download_address");
  let url:URL;
  try{url=new URL(input.download_url);}
  catch{throw new NativeAttachmentError("download_address");}
  if(url.protocol!=="https:"||url.hostname!=="files.oaiusercontent.com"||
     url.username||url.password||url.port||url.hash)
    throw new NativeAttachmentError("download_origin");
  if(input.file_name!==undefined&&(typeof input.file_name!=="string"||input.file_name.length>200))
    throw new NativeAttachmentError("media_metadata");
  const providedName=input.file_name?.trim();
  if(!providedName&&input.mime_type===undefined){
    // Both metadata fields are optional in ChatGPT's fileParams contract.
    return {url:url.toString(),filename:null,ext:null,limit:VIDEO_LIMIT};
  }
  const filename=providedName||("attachment."+(MIME_EXTENSION[input.mime_type||""]||"unknown"));
  const ext=extensionOf(filename);
  if(!ext)throw new NativeAttachmentError("media_metadata");
  if(input.mime_type!==undefined&&input.mime_type!==MIME[ext])
    throw new NativeAttachmentError("media_type_mismatch");
  return {url:url.toString(),filename,ext,limit:ext==="mp4"?VIDEO_LIMIT:IMAGE_LIMIT};
}

export async function fetchChatGPTFile(
  input:ChatGPTFile,request:typeof fetch=fetch,
):Promise<{bytes:Uint8Array<ArrayBuffer>;filename:string;sha256:string}>{
  const {url,filename,ext,limit}=validateChatGPTFile(input);
  let response:Response;
  try {
    response=await request(url,{
      method:"GET",redirect:"manual",
      headers:{"Accept":"application/octet-stream","Cache-Control":"no-store"},
    });
  }catch{throw new NativeAttachmentError("download_failed");}
  if(response.status!==200){
    await response.body?.cancel().catch(()=>{});
    throw new NativeAttachmentError(response.status>=300&&response.status<400?"download_redirect":"download_unavailable");
  }
  const declared=response.headers.get("content-length");
  const length=declared===null?null:Number(declared);
  if(declared!==null&&(!/^\d+$/.test(declared)||Number(declared)>limit)){
    await response.body?.cancel().catch(()=>{});
    throw new NativeAttachmentError("media_size");
  }
  if(!response.body)throw new NativeAttachmentError("media_empty");
  const reader=response.body.getReader();
  const parts:Uint8Array[]=[];
  const prefix=ext===null?new Uint8Array(8):null;
  let detectedExt=ext;
  let maxBytes=limit;
  let total=0;
  try{
    while(true){
      const {done,value}=await reader.read();
      if(done)break;
      if(prefix&&detectedExt===null){
        prefix.set(value.subarray(0,prefix.length-total),total);
        if(total+value.byteLength>=prefix.length){
          detectedExt=SIGNATURE_FORMATS.find(format=>looksLike(format,prefix))??null;
          if(detectedExt===null)throw new NativeAttachmentError("media_format");
          if(detectedExt!=="mp4")maxBytes=IMAGE_LIMIT;
        }
      }
      total+=value.byteLength;
      if(total>maxBytes||(length!==null&&length>maxBytes))throw new NativeAttachmentError("media_size");
      parts.push(value);
    }
  }catch(error){
    await reader.cancel().catch(()=>{});
    if(error instanceof NativeAttachmentError)throw error;
    throw new NativeAttachmentError("download_failed");
  }
  if(total===0)throw new NativeAttachmentError("media_empty");
  if(length!==null&&length!==total)throw new NativeAttachmentError("media_length");
  if(detectedExt===null)throw new NativeAttachmentError("media_format");
  const bytes=new Uint8Array(total);
  let offset=0;
  for(const part of parts){bytes.set(part,offset);offset+=part.byteLength;}
  if(!completeMedia(detectedExt,bytes))throw new NativeAttachmentError("media_format");
  const digest=await crypto.subtle.digest("SHA-256",bytes.buffer);
  const sha256=Array.from(new Uint8Array(digest),v=>v.toString(16).padStart(2,"0")).join("");
  return {bytes,filename:filename??`attachment.${detectedExt}`,sha256};
}

export async function importChatGPTFile(
  env:Env,origin:string,login:string,input:ChatGPTFile,
  request:typeof fetch=fetch,
):Promise<NativeMediaImport>{
  if(!login.trim())throw new Error("Authenticated editor identity is required.");
  // Validate the complete original object before creating an upload reservation.
  const {bytes,filename,sha256}=await fetchChatGPTFile(input,request);
  const grant=await createUpload(env,origin,{filename,actor:login}).catch(()=>{
    throw new NativeAttachmentError("upload_reservation_failed");
  });
  // Supply verification to the upload handler BEFORE its database transition
  // to stored. A corruption/missing-object error keeps the record 'uploading',
  // which check_upload, check_uploads and draft ownership checks all reject.
  const saved=await handleUploadPut(new Request(grant.upload_url,{
    method:"PUT",headers:{"Content-Length":String(bytes.byteLength)},body:bytes,
  }),env,{
    verifyBeforeFinalize:async ref=>{
      const persisted=await readUpload(env,ref);
      if(persisted.byteLength!==bytes.byteLength)
        throw new Error("Persisted media length mismatch.");
      const persistedDigest=await crypto.subtle.digest("SHA-256",persisted);
      const persistedHash=Array.from(new Uint8Array(persistedDigest),
        v=>v.toString(16).padStart(2,"0")).join("");
      if(persistedHash!==sha256)throw new Error("Persisted media hash mismatch.");
    },
  });
  if(!saved.ok)
    throw new NativeMediaImportError("Private media write or verification was not confirmed; reference is not draft-ready.",grant.reference,"unconfirmed");
  try{
    const ready=await uploadStatusForOwner(env.DB,grant.reference,login);
    if(ready?.status!=="stored"||ready.bytes!==bytes.byteLength)
      throw new Error("Upload readiness did not match expected owner and byte count.");
  }catch{
    throw new NativeMediaImportError("Private media readiness could not be confirmed. Check upload status before reuse.",grant.reference,"unconfirmed");
  }
  return {reference:grant.reference,filename,bytes:bytes.byteLength,sha256,status:"stored"};
}
