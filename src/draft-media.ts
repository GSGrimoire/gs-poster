import { esc, helpTip } from "./html.ts";
import {tiktokMedia,type Post} from "./db.ts";
import {PLATFORMS} from "./platforms.ts";

/** Does not grant approval or change media for already approved posts. */
export function draftMediaPanel(post: Post, csrf: string): string {
  if (!["draft","rejected"].includes(post.status) || post.approved_at) return "";
  const tt=tiktokMedia(post);
  return `
<style>
.media-drop{border:2px dashed var(--line);border-radius:9px;padding:18px;text-align:center;font:14px system-ui,sans-serif;cursor:pointer;transition:background .15s}
.media-drop:focus,.media-drop:hover,.media-drop.drag-over{border-color:var(--accent2);background:color-mix(in srgb,var(--accent2) 10%,var(--panel))}
.media-files{display:grid;gap:12px;margin:12px 0}
.media-upload-item{border:1px solid var(--line);padding:12px;border-radius:8px;display:grid;gap:7px}
.media-upload-item img{width:100px;height:100px;object-fit:contain;background:#0002;border-radius:6px}
.media-upload-item input[type=text]{width:100%}
.media-upload-item .media-status{font:13px system-ui,sans-serif;color:var(--muted)}
.media-targets{display:flex;gap:15px;flex-wrap:wrap}
.media-targets label{margin:0;display:flex;align-items:center;gap:7px}
</style>
<div class="adders" id="draft-media-panel" data-post="${esc(post.id)}" data-csrf="${esc(csrf)}"
 data-version="${esc(post.updated_at)}" data-facebook="${post.facebook_enabled ? "1" : "0"}"
 data-bluesky="${post.bluesky ? "1" : "0"}" data-tiktok="${post.tiktok_enabled ? "1" : "0"}"
 data-instagram="${post.instagram && !post.instagram.video ? "1" : "0"}"
 data-facebook-images="${post.images.length}" data-bluesky-images="${post.bluesky?.images.length ?? 0}"
 data-tiktok-images="${tt.images.length}" data-instagram-images="${post.instagram?.items.length ?? 0}">
  <p id="media-audit-warning" class="hint" role="status" aria-live="polite" hidden></p>
  <details class="adder" id="add-photos"><summary>+ Add photos</summary>
  ${helpTip("Photo upload limits", `JPG, PNG or GIF, up to 10 MB each. Choose destinations per photo. Limits are ${PLATFORMS.bluesky.maxPhotos} for Bluesky, ${PLATFORMS.tiktok.maxPhotos} for TikTok, ${PLATFORMS.facebook.maxPhotos} for Facebook and ${PLATFORMS.instagram.maxPhotos} for Instagram. Bluesky needs a photo description. Private uploads expire after 45 days.`)}
  <div id="media-drop" class="media-drop" tabindex="0" role="button" aria-label="Select or drop images">
    Drop images here, or click to choose
    <input type="file" id="media-files" accept=".jpg,.jpeg,.png,.gif,image/jpeg,image/png,image/gif" multiple hidden>
  </div>
  <div id="media-upload-items" class="media-files" aria-live="polite"></div>
  <div class="row"><button type="button" class="primary" id="media-upload-submit" disabled>Upload and attach images</button></div>
  <div role="status" id="media-upload-status" class="hint" aria-live="polite"></div>
  </details>
  <details class="adder" id="add-video"><summary>${post.video || post.bluesky?.video || tt.video || post.instagram?.video ? "+ Replace video" : "+ Add video"}</summary>
  ${helpTip("Video upload limits", "One private MP4, up to 50 MB. Facebook allows 20 MB for publishing. Choose photos or video for each platform.")}
  <div id="video-drop" class="media-drop" tabindex="0" role="button" aria-label="Select or drop MP4">
    Drop MP4 here, or click to choose
    <input type="file" id="video-file" accept=".mp4,video/mp4" hidden>
  </div>
  <video controls playsinline preload="metadata" id="video-preview" hidden style="max-width:100%;max-height:280px;margin-top:12px"></video>
  <p id="video-filename" class="hint"></p>
  <div class="media-targets">
    <label><input type="checkbox" id="video-facebook" ${post.facebook_enabled && !post.images.length ? "checked" : "disabled"}>Facebook</label>
    <label><input type="checkbox" id="video-bluesky" ${post.bluesky && !post.bluesky.images.length ? "checked" : "disabled"}>Bluesky</label>
    <label><input type="checkbox" id="video-tiktok" ${post.tiktok_enabled && !tt.images.length ? "checked" : "disabled"}>TikTok inbox</label>
    <label><input type="checkbox" id="video-instagram" ${post.instagram && !post.instagram.items.length ? "checked" : "disabled"}>Instagram Reel</label>
  </div>
  <label for="video-alt">Bluesky video alternative text</label>
  <input type="text" id="video-alt" maxlength="1000" placeholder="Describe the visible action in this video">
  <div class="row"><button type="button" class="primary" id="video-upload-submit" disabled>${post.video || post.bluesky?.video || tt.video ? "Upload and replace video" : "Upload and attach video"}</button></div>
  <div id="video-upload-status" class="hint" role="status" aria-live="polite"></div>
  </details>
</div>
<script src="/draft-media.js" defer></script>
`;
}

/** Single same-origin script; everything else is served by authenticated routes. */
export const DRAFT_MEDIA_JS = `
(() => {
  const panel = document.getElementById("draft-media-panel");
  if (!panel) return;
  const drop = document.getElementById("media-drop");
  const input = document.getElementById("media-files");
  const queue = document.getElementById("media-upload-items");
  const submit = document.getElementById("media-upload-submit");
  const status = document.getElementById("media-upload-status");
  let files = [];
  let running = window.gsMediaBusy = false;
  // Read the version on every action: the editor's autosave (#61) moves it.
  const post = panel.dataset.post;
  const csrf = panel.dataset.csrf;
  // An attachment that succeeded without a confirmed activity log stays
  // reported in this tab, across retries and reloads of this draft. Advisory
  // only: it is not an audit record and grants nothing.
  const warningKey = "gs-poster-audit-warning:" + post;
  const warningLine = document.getElementById("media-audit-warning");
  let auditWarned = false;
  try { auditWarned = sessionStorage.getItem(warningKey) === "1"; } catch {}
  function showAuditWarning() {
    if (!auditWarned || !warningLine) return;
    warningLine.textContent = "An earlier attachment to this draft succeeded, but its activity log was not confirmed. Check the attached media before approving.";
    warningLine.hidden = false;
  }
  function rememberAuditWarning() {
    auditWarned = true;
    try { sessionStorage.setItem(warningKey, "1"); } catch {}
    showAuditWarning();
  }
  showAuditWarning();

  const videoInput = document.getElementById("video-file");
  const videoDrop = document.getElementById("video-drop");
  const videoPreview = document.getElementById("video-preview");
  const videoName = document.getElementById("video-filename");
  const videoSubmit = document.getElementById("video-upload-submit");
  const videoStatus = document.getElementById("video-upload-status");
  const videoFacebook = document.getElementById("video-facebook");
  const videoBluesky = document.getElementById("video-bluesky");
  const videoTikTok = document.getElementById("video-tiktok");
  const videoInstagram = document.getElementById("video-instagram");
  const videoAlt = document.getElementById("video-alt");
  let selectedVideo = null;
  let previewUrl = null;
  function chooseVideo(file) {
    if (running || !file) return;
    if (!file.name.toLowerCase().endsWith(".mp4") || file.size <= 0 || file.size > 50_000_000) {
      videoStatus.textContent = "Choose a nonempty MP4 up to 50 MB.";return;
    }
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    selectedVideo = file;
    previewUrl = URL.createObjectURL(file);
    videoPreview.src = previewUrl;videoPreview.hidden = false;
    videoName.textContent = file.name+" ("+(file.size/1048576).toFixed(1)+" MB)";
    videoSubmit.disabled = videoFacebook.disabled && videoBluesky.disabled && videoTikTok.disabled && videoInstagram.disabled;
    videoStatus.textContent = "";
  }
  videoDrop.addEventListener("click", () => videoInput.click());
  videoDrop.addEventListener("keydown", e => {
    if(e.key==="Enter" || e.key===" ") {e.preventDefault();videoInput.click();}
  });
  videoDrop.addEventListener("dragover", e=>{e.preventDefault();videoDrop.classList.add("drag-over");});
  videoDrop.addEventListener("dragleave",()=>videoDrop.classList.remove("drag-over"));
  videoDrop.addEventListener("drop",e=>{
    e.preventDefault();videoDrop.classList.remove("drag-over");
    chooseVideo(e.dataTransfer?.files?.[0]);
  });
  videoInput.addEventListener("change",()=>{
    chooseVideo(videoInput.files?.[0]);videoInput.value="";
  });

  function showError(error) { status.textContent = error instanceof Error ? error.message : String(error); }
  function choose(fileList) {
    if (running) return;
    const selected = Array.from(fileList);
    for (const file of selected) {
      const ext = (file.name.split(".").pop() || "").toLowerCase();
      if (ext === "mp4") {chooseVideo(file);continue;}
      if (!["jpg","jpeg","png","gif"].includes(ext) || file.size <= 0 || file.size > 10 * 1024 * 1024) {
        status.textContent = "Only JPG, PNG or GIF files between 1 byte and 10 MB can be uploaded.";
        continue;
      }
      const record = { file, node: null, alt: null, facebook: null, bluesky: null, tiktok: null, instagram: null, result: null };
      const item = document.createElement("div");
      item.className = "media-upload-item";
      const preview = document.createElement("img");
      preview.alt = "Selected image preview";
      const blobUrl = URL.createObjectURL(file);
      preview.src = blobUrl;
      preview.onload = () => URL.revokeObjectURL(blobUrl);
      const name = document.createElement("strong");
      name.textContent = file.name + " (" + (file.size/1048576).toFixed(1) + " MB)";
      const targets = document.createElement("div");
      targets.className = "media-targets";
      for (const [kind, label, limit] of [
        ["facebook","Facebook",${PLATFORMS.facebook.maxPhotos}],
        ["bluesky","Bluesky",${PLATFORMS.bluesky.maxPhotos}],
        ["tiktok","TikTok carousel",${PLATFORMS.tiktok.maxPhotos}],
        ["instagram","Instagram",${PLATFORMS.instagram.maxPhotos}]
      ]) {
        if (panel.dataset[kind] !== "1") continue;
        const text = document.createElement("label");
        const box = document.createElement("input");
        box.type = "checkbox";
        const base=Number(panel.dataset[kind+"Images"]||0);
        const selected=files.filter(x=>!!x[kind]?.checked).length;
        box.checked=base+selected<limit;
        if(!box.checked)text.title="Platform gallery already has its maximum number of images.";
        record[kind] = box;
        text.append(box, document.createTextNode(label)); targets.append(text);
      }
      const altLabel = document.createElement("label");
      altLabel.textContent = "Alternative text for Bluesky";
      const alt = document.createElement("input");
      alt.type = "text";alt.maxLength = 1000;
      alt.placeholder = "Describe what is visible in this image";
      altLabel.append(alt);
      record.alt = alt;
      if (!record.bluesky || !record.bluesky.checked) altLabel.hidden = true;
      else record.bluesky.addEventListener("change", () => { altLabel.hidden = !record.bluesky.checked; });
      const progress = document.createElement("span");
      progress.className = "media-status";progress.textContent = "Ready";
      record.result = progress;record.node = item;
      item.append(preview,name,targets,altLabel,progress);queue.append(item);
      files.push(record);
    }
    submit.disabled = files.length === 0;
  }
  drop.addEventListener("click", () => input.click());
  drop.addEventListener("keydown", e => {if(e.key==="Enter"||e.key===" "){e.preventDefault();input.click();}});
  input.addEventListener("change", () => { choose(input.files);input.value=""; });
  drop.addEventListener("dragover",e => {e.preventDefault();drop.classList.add("drag-over");});
  drop.addEventListener("dragleave",()=>drop.classList.remove("drag-over"));
  drop.addEventListener("drop", e => {
    e.preventDefault();drop.classList.remove("drag-over");
    if(e.dataTransfer?.files) choose(e.dataTransfer.files);
  });

  async function api(route, payload) {
    const r = await fetch("/post/"+encodeURIComponent(post)+"/"+route, {
      method:"POST",credentials:"same-origin",
      headers:{"Content-Type":"application/json"},
      body:JSON.stringify({csrf, ...payload})
    });
    const v = await r.json().catch(() => ({}));
    if (!r.ok || v.error) throw new Error(v.error || "Request failed ("+r.status+").");
    return v;
  }

  const unsaved = () => typeof window.gsEditorDirty === "function" && window.gsEditorDirty();
  const importButton = document.getElementById("tt-import");
  const importStatus = document.getElementById("tt-import-status");
  importButton?.addEventListener("click", async () => {
    if (running) return;
    if (unsaved()) {
      importStatus.textContent = "Save your draft changes before preparing TikTok photos.";
      return;
    }
    let indices;
    try { indices = JSON.parse(importButton.dataset.indices || "[]"); }
    catch { importStatus.textContent = "Invalid image list. Reload the draft."; return; }
    if (!Array.isArray(indices) || !indices.every(Number.isSafeInteger)) return;
    running = window.gsMediaBusy = true;
    importButton.disabled = true;
    let completed = 0;
    const auditWarnings = [];
    try {
      for (const index of indices) {
        importStatus.textContent = "Preparing TikTok image " + (completed + 1) + " of " + indices.length + "...";
        const result = await api("import-tiktok-image", {
          index, expected_updated_at: panel.dataset.version
        });
        panel.dataset.version = result.updated_at;
        if (result.audit_warning) { auditWarnings.push(result.audit_warning); rememberAuditWarning(); }
        // Keep the owner's approval form and the editor's version fences current.
        document.querySelectorAll('input[name="expected_updated_at"]').forEach(field => {
          field.value = result.updated_at;
        });
        completed++;
      }
      if (auditWarnings.length) {
        importStatus.textContent = "Prepared " + completed +
          " images, but the activity log was not confirmed. Reload the editor to inspect them.";
        return;
      }
      importStatus.textContent = "Prepared " + completed + " images. Refreshing the editor...";
      location.reload();
    } catch(error) {
      importStatus.textContent = "Stopped after " + completed + " of " + indices.length + " images: " +
        (error instanceof Error ? error.message : String(error)) +
        (completed ? " Reload to see the completed images and prepare the remainder." : "");
      // A successful earlier import changed the database without changing the
      // currently displayed photo tiles. Reload before any further operation.
      importButton.disabled = completed > 0;
    } finally {
      running = window.gsMediaBusy = false;
      if (completed === 0) importButton.disabled = false;
    }
  });
  document.querySelectorAll("[data-prepare-video]").forEach(button=>{
    button.addEventListener("click",async()=>{
      if(running)return;
      const target=button.dataset.prepareVideo;
      const statusLine=document.createElement("p");
      statusLine.className="hint";
      statusLine.setAttribute("role","status");
      button.parentElement.insertAdjacentElement("afterend",statusLine);
      if(unsaved()){
        statusLine.textContent="Save the draft before preparing its linked video.";
        return;
      }
      running=window.gsMediaBusy=true;
      button.disabled=true;
      try{
        statusLine.textContent="Importing and verifying the linked video in private storage...";
        const result=await api("import-video",{target,expected_updated_at:panel.dataset.version});
        panel.dataset.version=result.updated_at;
        if(result.audit_warning)rememberAuditWarning();
        statusLine.textContent=result.audit_warning||"Video privately prepared. Refreshing the editor...";
        if(!result.audit_warning)location.reload();
      }catch(e){
        statusLine.textContent="Video could not be prepared: "+(e instanceof Error?e.message:String(e))+
          ". Reload before retrying if the result was uncertain.";
        button.disabled=false;
      }finally{running=window.gsMediaBusy=false;}
    });
  });
  videoSubmit.addEventListener("click",async()=>{
    if(running || !selectedVideo)return;
    if(unsaved()){videoStatus.textContent="Save your text changes first, then add the video.";return;}
    const facebook=!!videoFacebook.checked,bluesky=!!videoBluesky.checked,tiktok=!!videoTikTok.checked,instagram=!!videoInstagram.checked;
    if (!facebook && !bluesky && !tiktok && !instagram) {videoStatus.textContent="Choose at least one available platform.";return;}
    const alt=videoAlt.value.trim();
    if (bluesky && !alt) {videoStatus.textContent="Bluesky requires alternative text.";return;}
    running=window.gsMediaBusy=true;videoSubmit.disabled=true;
    try {
      videoStatus.textContent="Creating private upload...";
      const grant=await api("video-link",{filename:selectedVideo.name});
      videoStatus.textContent="Uploading video...";
      const uploaded=await fetch(grant.upload_url,{method:"PUT",body:selectedVideo,credentials:"same-origin"});
      const body=await uploaded.json().catch(()=>({}));
      if (!uploaded.ok || !body.ok)throw new Error(body.error || "Video upload failed.");
      videoStatus.textContent="Attaching video to the draft...";
      const saved=await api("attach-video",{
        reference:body.reference,alt,facebook,bluesky,tiktok,instagram,expected_updated_at:panel.dataset.version
      });
      panel.dataset.version=saved.updated_at;
      if(saved.audit_warning){
        rememberAuditWarning();
        videoStatus.textContent=saved.audit_warning+" The video is attached. Reload the page to inspect it.";
      }else{
        videoStatus.textContent="Video attached. Refreshing...";
        location.reload();
      }
    } catch(error) {
      videoStatus.textContent="Could not attach: "+(error instanceof Error?error.message:String(error));
      videoSubmit.disabled=false;
    } finally {running = window.gsMediaBusy = false;}
  });
  submit.addEventListener("click", async () => {
    if (running) return;
    if (unsaved()) {status.textContent = "Save your text changes first, then add photos.";return;}
    running = window.gsMediaBusy = true;submit.disabled = true;status.textContent = "";
    let completed = 0;
    let auditWarning = "";
    for (const item of files) {
      if (item.result.textContent === "Attached") continue;
      try {
        const facebook = !!item.facebook?.checked;
        const bluesky = !!item.bluesky?.checked;
        const tiktok = !!item.tiktok?.checked;
        const instagram = !!item.instagram?.checked;
        const alt = item.alt.value.trim();
        if (!facebook && !bluesky && !tiktok && !instagram) throw new Error("Choose at least one platform.");
        if (bluesky && !alt) throw new Error("Bluesky needs image alternative text.");
        item.result.textContent = "Creating private upload...";
        const grant = await api("upload-link", {filename:item.file.name});
        item.result.textContent = "Uploading image...";
        const uploaded = await fetch(grant.upload_url, {method:"PUT",body:item.file,credentials:"same-origin"});
        const uploadedBody = await uploaded.json().catch(() => ({}));
        if (!uploaded.ok || !uploadedBody.ok) throw new Error(uploadedBody.error || "Upload transfer failed.");
        item.result.textContent = "Attaching to draft...";
        const result = await api("attach-image", {
          reference:uploadedBody.reference, alt,facebook,bluesky,tiktok,instagram,expected_updated_at:panel.dataset.version
        });
        panel.dataset.version = result.updated_at;
        auditWarning = result.audit_warning || auditWarning;
        if (result.audit_warning) rememberAuditWarning();
        item.result.textContent = "Attached";
        completed++;
      } catch (error) {
        item.result.textContent = "Could not attach: "+(error instanceof Error?error.message:String(error));
        status.textContent = "Some files could not be attached. Check each item before trying again.";
        // Stop after concurrency errors so subsequent files cannot clobber a newer draft.
        break;
      }
    }
    running = window.gsMediaBusy = false;submit.disabled = false;
    if (auditWarning) status.textContent += " " + auditWarning + " Reload the draft to review the attached photos.";
    else if (completed && files.every(x=>x.result.textContent === "Attached")) {
      status.textContent = "All images attached. Refreshing post preview...";
      location.reload();
    }
  });
})();
`;
