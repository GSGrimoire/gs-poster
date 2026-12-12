/** Preserve completed private media imports independently of audit availability. */
import {NativeAttachmentError,NativeMediaImportError,type ChatGPTFile,type NativeAttachmentFailure,type NativeMediaImport} from "./chatgpt-native.ts";
export interface NativeBatchResult{
  requested:number;
  imported_count:number;
  all_ready:boolean;
  uploads:Array<{index:number}&NativeMediaImport>;
  stopped_reason:string|null;
  stopped_code:NativeAttachmentFailure|"storage_unconfirmed"|"audit_failed"|"import_failed"|null;
  stopped_at_index:number|null;
  audit_warnings:Array<{index:number;reason:string}>;
  recoverable:Array<{index:number;reference:string;storage_state:"unconfirmed"}>;
}
export async function runNativeBatch(
  files:ChatGPTFile[],
  importOne:(file:ChatGPTFile)=>Promise<NativeMediaImport>,
  auditOne:(stored:NativeMediaImport)=>Promise<unknown>,
):Promise<NativeBatchResult>{
  const uploads:NativeBatchResult["uploads"]=[];
  const audit_warnings:NativeBatchResult["audit_warnings"]=[];
  const recoverable:NativeBatchResult["recoverable"]=[];
  let stopped_reason:string|null=null;
  let stopped_code:NativeBatchResult["stopped_code"]=null;
  let stopped_at_index:number|null=null;
  for(const [position,file] of files.entries()){
    const index=position+1;
    let stored:NativeMediaImport;
    try{stored=await importOne(file);}
    catch(error){
      stopped_at_index=index;
      if(error instanceof NativeMediaImportError){
        recoverable.push({index,reference:error.reference,storage_state:error.storage_state});
        stopped_code="storage_unconfirmed";
        stopped_reason=error.message;
      }else if(error instanceof NativeAttachmentError){
        stopped_code=error.code;
        stopped_reason=error.message;
      }else{
        stopped_code="import_failed";
        stopped_reason="Attachment could not be imported or verified. Use secure browser fallback.";
      }
      break;
    }
    // This MUST happen before audit, otherwise an audit outage hides stored bytes.
    uploads.push({index,...stored});
    try{await auditOne(stored);}
    catch{
      audit_warnings.push({index,reason:"Audit logging failed after confirmed private storage."});
      stopped_reason="Import stored successfully, but audit logging failed. Retain returned reference and stop further imports.";
      stopped_code="audit_failed";
      stopped_at_index=index;
      break;
    }
  }
  return {
    requested:files.length,imported_count:uploads.length,
    all_ready:uploads.length===files.length && stopped_reason===null,
    uploads,stopped_reason,stopped_code,stopped_at_index,audit_warnings,recoverable,
  };
}
