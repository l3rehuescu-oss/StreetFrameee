
/* =========================================================
   STREETFRAME — COMPLETE FRONTEND SCRIPT
   Supabase + private galleries + SumUp manual payments
   Zero commission. No marketplace. Admin-owned workflow.
   ========================================================= */

"use strict";

/* -------------------- CONFIGURATION -------------------- */

const SUPABASE_URL = "https://enfcganidowzghnmhhyl.supabase.co";
const SUPABASE_PUBLIC_KEY = "sb_publishable_qhER_6vnAy6CPR9LlS7nmA_9QNJqqzL";

const FUNCTION_URL = "/api";

const SUMUP_LINKS = {
  "5": "https://pay.sumup.com/r/s/QEDIP0RZ",
  "10": "https://pay.sumup.com/r/s/QUUOXX30",
  "25": "https://pay.sumup.com/r/s/QPR0BF2H",
  "50": "https://pay.sumup.com/r/s/QS3GQPTS"
};

const PACKAGES = {
  "5":  { price: 5, photos: 1,  label: "1 Photo" },
  "10": { price: 10, photos: 3,  label: "3 Photos" },
  "25": { price: 25, photos: 10, label: "10 Photos" },
  "50": { price: 50, photos: null, label: "Full Session" }
};

const ORIGINALS_BUCKET = "streetframe-originals";
const PREVIEWS_BUCKET = "streetframe-previews";
const PREVIEW_MAX_WIDTH = 1400;
const PREVIEW_QUALITY = 0.78;
const SIGNED_URL_SECONDS = 3600;

/* -------------------- SUPABASE CLIENT -------------------- */

if (!window.supabase || !window.supabase.createClient) {
  alert("STREETFRAME could not load Supabase. Please refresh the page.");
  throw new Error("Supabase SDK unavailable.");
}

const supabaseClient = window.supabase.createClient(
  SUPABASE_URL,
  SUPABASE_PUBLIC_KEY,
  {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true
    },
    global: {
      headers: {
        "x-client-info": "streetframe-web"
      }
    }
  }
);

/* -------------------- APPLICATION STATE -------------------- */

const state = {
  user: null,
  isAdmin: false,
  currentView: "home",
  currentGallery: null,
  galleryPhotos: [],
  selectedPhotoIds: new Set(),
  selectedPackage: null,
  currentOrderId: null,
  adminGalleries: [],
  uploadGalleryId: null,
  adminOrders: [],
  adminPhotos: []
};

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) =>
  Array.from(root.querySelectorAll(selector));

function escapeHTML(value) {
  return String(value ?? "").replace(/[&<>"']/g, character => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#039;"
  })[character]);
}

function showMessage(element, message, type = "info") {
  if (!element) return;
  element.textContent = message;
  element.dataset.type = type;
  element.style.display = "block";
}

function hideMessage(element) {
  if (!element) return;
  element.textContent = "";
  element.style.display = "none";
}

function setButtonLoading(button, loading, text = "Please wait...") {
  if (!button) return;
  if (loading) {
    button.dataset.originalText = button.textContent;
    button.disabled = true;
    button.textContent = text;
  } else {
    button.disabled = false;
    if (button.dataset.originalText) {
      button.textContent = button.dataset.originalText;
      delete button.dataset.originalText;
    }
  }
}

function showToast(message) {
  const toast = $("#toast");
  if (!toast) {
    console.log(message);
    return;
  }
  toast.textContent = message;
  toast.classList.add("visible");
  clearTimeout(showToast.timeout);
  showToast.timeout = setTimeout(() => {
    toast.classList.remove("visible");
  }, 3500);
}

function formatDate(value) {
  if (!value) return "—";
  return new Date(value).toLocaleString();
}

function makeSessionCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let result = "";
  for (let i = 0; i < 8; i++) {
    result += chars[Math.floor(Math.random() * chars.length)];
  }
  return result;
}

/* -------------------- EDGE FUNCTION REQUESTS -------------------- */

/*
  Direct fetch is used for get-gallery instead of functions.invoke.
  This makes the request URL, headers and response handling explicit.
*/

async function callEdgeFunction(functionName, payload = {}) {
  const endpoint = `${FUNCTION_URL}/${encodeURIComponent(functionName)}`;
  let response;

  try {
    response = await fetch(endpoint, {
      method: "POST",
      mode: "cors",
      cache: "no-store",
      credentials: "omit",
      headers: {
        "Content-Type": "application/json",
        "apikey": SUPABASE_PUBLIC_KEY
      },
      body: JSON.stringify(payload)
    });
  } catch (error) {
    console.error(`STREETFRAME ${functionName} network/CORS failure:`, error);
    const detail = error && error.message ? ` (${error.message})` : "";
    throw new Error(
      `Cloudflare could not reach the ${functionName} service. Check the Worker deployment and Supabase Edge Function.${detail}`
    );
  }

  const raw = await response.text();
  let data = {};

  try {
    data = raw ? JSON.parse(raw) : {};
  } catch {
    throw new Error(
      `${functionName} returned HTTP ${response.status}, but its response was not valid JSON: ${raw.slice(0, 300)}`
    );
  }

  if (!response.ok || data.success === false) {
    const serverMessage = data.error || data.message || data.msg;
    throw new Error(
      `${functionName} returned HTTP ${response.status}: ${serverMessage || raw.slice(0, 300) || "Unknown server error."}`
    );
  }

  return data;
}

async function callAdminFunction(action, payload = {}) {
  const { data: sessionData } = await supabaseClient.auth.getSession();
  const accessToken = sessionData?.session?.access_token;

  if (!accessToken) {
    throw new Error("Your administrator session has expired. Please log in again.");
  }

  const response = await fetch(`${FUNCTION_URL}/manage-orders`, {
    method: "POST",
    mode: "cors",
    headers: {
      "Content-Type": "application/json",
      "apikey": SUPABASE_PUBLIC_KEY,
      "Authorization": `Bearer ${accessToken}`
    },
    body: JSON.stringify({
      action,
      ...payload
    })
  });

  const raw = await response.text();
  let data;

  try {
    data = raw ? JSON.parse(raw) : {};
  } catch {
    throw new Error("The server returned an invalid response.");
  }

  if (!response.ok || data.success === false) {
    throw new Error(data.error || data.message || `Request failed (${response.status}).`);
  }

  return data;
}

/* -------------------- NAVIGATION -------------------- */

function navigateTo(viewName, updateHash = true) {
  const target = $(`[data-view="${viewName}"]`);
  if (!target) {
    console.warn("Unknown view:", viewName);
    return;
  }

  $$(".view").forEach(view => view.classList.remove("active"));
  target.classList.add("active");

  state.currentView = viewName;

  $$("[data-view-link]").forEach(link => {
    link.classList.toggle(
      "active",
      link.dataset.viewLink === viewName
    );
  });

  const mobileNav = $("#mobileNav");
  if (mobileNav) mobileNav.classList.remove("open");

  if (updateHash) {
    history.pushState({ view: viewName }, "", `#${viewName}`);
  }

  window.scrollTo({ top: 0, behavior: "smooth" });

  if (viewName === "admin-dashboard" && state.isAdmin) {
    loadAdminDashboard();
  }
}

function handleHashNavigation() {
  const hash = window.location.hash.replace("#", "") || "home";
  const validViews = [
    "home",
    "customer-gallery",
    "photographer-login",
    "admin-dashboard",
    "terms",
    "privacy"
  ];

  if (hash === "how-it-works") {
    navigateTo("home", false);
    setTimeout(() => {
      $("#how-it-works")?.scrollIntoView({ behavior: "smooth" });
    }, 100);
    return;
  }

  navigateTo(validViews.includes(hash) ? hash : "home", false);
}

function setupNavigation() {
  $$("[data-view-link]").forEach(link => {
    link.addEventListener("click", event => {
      event.preventDefault();
      navigateTo(link.dataset.viewLink);
    });
  });

  $$("[data-scroll-link]").forEach(link => {
    link.addEventListener("click", event => {
      const href = link.getAttribute("href") || "";
      const id = href.replace("#", "");
      const section = document.getElementById(id);

      if (section) {
        event.preventDefault();
        navigateTo("home", false);
        setTimeout(() => {
          document.getElementById(id)?.scrollIntoView({
            behavior: "smooth"
          });
        }, 100);
      }
    });
  });

  $("#mobileMenuToggle")?.addEventListener("click", () => {
    $("#mobileNav")?.classList.toggle("open");
  });

  window.addEventListener("popstate", handleHashNavigation);
  window.addEventListener("hashchange", handleHashNavigation);

  handleHashNavigation();
}

/* -------------------- AUTHENTICATION -------------------- */

async function verifyAdmin() {
  if (!state.user) return false;

  const { data, error } = await supabaseClient
    .from("user_roles")
    .select("role")
    .eq("user_id", state.user.id)
    .eq("role", "admin")
    .maybeSingle();

  if (error) {
    console.error("Admin permission check:", error);
    throw new Error("Could not verify administrator permission: " + error.message);
  }

  return data?.role === "admin";
}

async function loginAdmin(event) {
  event.preventDefault();

  const form = event.currentTarget;
  const button = $("button[type='submit']", form);
  const message = $("#adminLoginMessage");

  hideMessage(message);

  const email = $("#adminEmail")?.value.trim();
  const password = $("#adminPassword")?.value;

  if (!email || !password) {
    showMessage(message, "Enter your email and password.", "error");
    return;
  }

  setButtonLoading(button, true, "Signing in...");

  try {
    const { data, error } = await supabaseClient.auth.signInWithPassword({
      email,
      password
    });

    if (error) throw error;

    state.user = data.user;
    state.isAdmin = await verifyAdmin();

    if (!state.isAdmin) {
      await supabaseClient.auth.signOut();
      state.user = null;
      throw new Error("This account does not have administrator access.");
    }

    showToast("Administrator login successful.");
    navigateTo("admin-dashboard");
    await loadAdminDashboard();

  } catch (error) {
    console.error("Login error:", error);
    showMessage(message, error.message || "Login failed.", "error");
  } finally {
    setButtonLoading(button, false);
  }
}

async function logoutAdmin() {
  try {
    await supabaseClient.auth.signOut();
  } catch (error) {
    console.error(error);
  }

  state.user = null;
  state.isAdmin = false;
  state.currentGallery = null;
  state.galleryPhotos = [];
  state.selectedPhotoIds.clear();

  navigateTo("home");
  showToast("You have been signed out.");
}

async function restoreAuthentication() {
  const { data, error } = await supabaseClient.auth.getSession();

  if (error || !data.session?.user) return;

  state.user = data.session.user;

  try {
    state.isAdmin = await verifyAdmin();
    if (state.isAdmin && window.location.hash === "#admin-dashboard") {
      navigateTo("admin-dashboard", false);
      await loadAdminDashboard();
    }
  } catch (error) {
    console.error("Session restoration:", error);
    state.isAdmin = false;
  }
}

/* -------------------- ADMIN GALLERIES -------------------- */

// Returns "" for an automatic code, or the photographer's own code, cleaned up.
function readOwnCode(value) {
  const code = String(value || "").trim().toUpperCase().replace(/\s+/g, "");
  if (code && !/^[A-Z0-9-]{6,20}$/.test(code)) {
    throw new Error("The code needs 6 to 20 letters or numbers. Leave it empty for an automatic code.");
  }
  return code;
}

async function insertGallery(fields, ownCode) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const { data, error } = await supabaseClient
      .from("sessions")
      .insert({
        photographer_id: state.user.id,
        session_code: ownCode || makeSessionCode(),
        status: "published",
        photo_count: 0,
        ...fields
      })
      .select()
      .single();

    if (!error) return data;
    if (!String(error.message).toLowerCase().includes("duplicate")) throw error;
    if (ownCode) throw new Error(`The code ${ownCode} is already used. Choose another one.`);
  }
  throw new Error("Could not create a unique code. Please try again.");
}

async function createGallery(event) {
  event.preventDefault();

  if (!state.isAdmin || !state.user) {
    showToast("Please log in as administrator.");
    return;
  }

  const form = event.currentTarget;
  const button = $("button[type='submit']", form);
  const message = $("#sessionCreateMessage");

  hideMessage(message);

  const title = $("#sessionTitle")?.value.trim();
  const location = $("#sessionLocation")?.value.trim() || "";

  if (!title) {
    showMessage(message, "Please enter a gallery title.", "error");
    return;
  }

  setButtonLoading(button, true, "Creating gallery...");

  try {
    const expiry = $("#sessionExpiry")?.value;
    const created = await insertGallery({
      title,
      location,
      expires_at: expiry ? new Date(`${expiry}T23:59:59`).toISOString() : null
    }, readOwnCode($("#sessionOwnCode")?.value));

    showMessage(
      message,
      `Gallery created. Customer code: ${created.session_code}`,
      "success"
    );

    form.reset();
    await loadAdminGalleries();
    await loadUploadGalleryOptions();

  } catch (error) {
    console.error("Create gallery:", error);
    showMessage(message, error.message, "error");
  } finally {
    setButtonLoading(button, false);
  }
}

async function loadAdminGalleries() {
  const container = $("#adminGalleryList");
  if (!container || !state.user) return;

  container.innerHTML = "<p>Loading galleries...</p>";

  const { data, error } = await supabaseClient
    .from("sessions")
    .select("*")
    .eq("photographer_id", state.user.id)
    .neq("status", "deleted")
    .order("created_at", { ascending: false });

  if (error) {
    console.error("Load galleries:", error);
    container.innerHTML = `<p class="error">${escapeHTML(error.message)}</p>`;
    return;
  }

  state.adminGalleries = data || [];

  if (!state.adminGalleries.length) {
    container.innerHTML = "<p>No galleries created yet.</p>";
    return;
  }

  container.innerHTML = state.adminGalleries.map(gallery => `
    <article class="admin-gallery-card"
      data-search="${escapeHTML(`${gallery.title} ${gallery.session_code}`.toLowerCase())}">
      <div>
        <h3>${escapeHTML(gallery.title)}</h3>
        <p class="sf-big-code">${escapeHTML(gallery.session_code)}</p>
        <p class="sf-photos ${Number(gallery.photo_count || 0) ? "" : "is-empty"}">
          ${Number(gallery.photo_count || 0)
            ? `${Number(gallery.photo_count)} photos`
            : "No photos yet"}
        </p>
        ${gallery.location ? `<p>${escapeHTML(gallery.location)}</p>` : ""}
      </div>
      <div class="sf-card-actions">
        ${gallery.status === "published" ? `
        <button type="button" class="button button-primary"
          data-add-photos="${escapeHTML(gallery.id)}">Add photos</button>
        <button type="button" class="button button-secondary"
          data-show-code="${escapeHTML(gallery.id)}">Show QR code</button>` : ""}
        <button type="button" class="button button-secondary"
          data-copy-code="${escapeHTML(gallery.session_code)}">Copy code</button>
      </div>
    </article>
  `).join("");

  bindQuickActions(container);
  filterGalleries();

  $$("[data-copy-code]", container).forEach(button => {
    button.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(button.dataset.copyCode);
        showToast("Gallery code copied.");
      } catch {
        showToast("Gallery code: " + button.dataset.copyCode);
      }
    });
  });
}

async function loadUploadGalleryOptions() {
  const select = $("#uploadSessionSelect");
  if (!select) return;

  if (!state.adminGalleries.length) {
    await loadAdminGalleries();
  }

  select.innerHTML = `<option value="">Select a gallery</option>`;

  state.adminGalleries
    .filter(gallery => gallery.status === "published")
    .forEach(gallery => {
      const option = document.createElement("option");
      option.value = gallery.id;
      option.textContent = `${gallery.title} (${gallery.session_code})`;
      select.appendChild(option);
    });
}

/* -------------------- IMAGE PREVIEW GENERATION -------------------- */

function canvasToBlob(canvas, type, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => {
      if (blob) resolve(blob);
      else reject(new Error("Could not create image preview."));
    }, type, quality);
  });
}

async function createWatermarkedPreview(file) {
  if (file.type === "image/heic" || /\.heic$/i.test(file.name)) {
    throw new Error(
      `${file.name}: HEIC preview conversion is not supported by this browser. Convert it to JPEG first.`
    );
  }

  const bitmap = await createImageBitmap(file);

  const scale = Math.min(1, PREVIEW_MAX_WIDTH / bitmap.width);
  const width = Math.round(bitmap.width * scale);
  const height = Math.round(bitmap.height * scale);

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;

  const context = canvas.getContext("2d");
  context.drawImage(bitmap, 0, 0, width, height);

  const fontSize = Math.max(22, Math.round(width / 22));
  context.font = `bold ${fontSize}px Arial`;
  context.textAlign = "center";
  context.textBaseline = "middle";

  context.fillStyle = "rgba(255,255,255,0.68)";
  context.strokeStyle = "rgba(0,0,0,0.24)";
  context.lineWidth = Math.max(1, fontSize / 12);

  context.save();
  context.translate(width / 2, height / 2);
  context.rotate(-Math.PI / 8);

  const watermark = "STREETFRAME";
  const spacing = fontSize * 4;

  for (let y = -height; y <= height; y += spacing) {
    for (let x = -width; x <= width; x += spacing * 2) {
      context.strokeText(watermark, x, y);
      context.fillText(watermark, x, y);
    }
  }

  context.restore();
  bitmap.close();

  return await canvasToBlob(canvas, "image/jpeg", PREVIEW_QUALITY);
}

/* -------------------- PHOTO UPLOAD -------------------- */

async function uploadPhotos(event) {
  event.preventDefault();

  if (!state.isAdmin || !state.user) {
    showToast("Please log in first.");
    return;
  }

  const form = event.currentTarget;
  const button = $("button[type='submit']", form);
  const message = $("#uploadMessage");
  const sessionId = $("#uploadSessionSelect")?.value;
  const files = Array.from($("#photoFiles")?.files || []);

  hideMessage(message);

  if (!sessionId) {
    showMessage(message, "Select a gallery first.", "error");
    return;
  }

  if (!files.length) {
    showMessage(message, "Select at least one photo.", "error");
    return;
  }

  const gallery = state.adminGalleries.find(item => item.id === sessionId);
  if (!gallery) {
    showMessage(message, "Selected gallery was not found. Refresh and try again.", "error");
    return;
  }

  setButtonLoading(button, true, "Uploading photos...");

  let uploadedPaths = [];
  let insertedPhotos = [];

  try {
    const { data: existingPhotos, error: existingError } = await supabaseClient
      .from("photos")
      .select("display_order")
      .eq("session_id", sessionId)
      .neq("status", "deleted");

    if (existingError) throw existingError;

    let order = (existingPhotos || []).reduce(
      (max, photo) => Math.max(max, Number(photo.display_order || 0)),
      0
    );

    for (let index = 0; index < files.length; index++) {
      const file = files[index];

      if (!file.type.startsWith("image/")) {
        throw new Error(`${file.name} is not a supported image.`);
      }

      if (file.size > 25 * 1024 * 1024) {
        throw new Error(`${file.name} exceeds the 25 MB file limit.`);
      }

      const photoId = crypto.randomUUID();
      const originalPath =
        `${state.user.id}/${sessionId}/${photoId}-original.${getExtension(file.name)}`;
      const previewPath =
        `${state.user.id}/${sessionId}/${photoId}-preview.jpg`;

      showMessage(
        message,
        `Uploading ${index + 1} of ${files.length}: ${file.name}`,
        "info"
      );

      const { error: originalError } = await supabaseClient.storage
        .from(ORIGINALS_BUCKET)
        .upload(originalPath, file, {
          contentType: file.type,
          upsert: false
        });

      if (originalError) throw originalError;
      uploadedPaths.push({ bucket: ORIGINALS_BUCKET, path: originalPath });

      const previewBlob = await createWatermarkedPreview(file);

      const { error: previewError } = await supabaseClient.storage
        .from(PREVIEWS_BUCKET)
        .upload(previewPath, previewBlob, {
          contentType: "image/jpeg",
          upsert: false
        });

      if (previewError) throw previewError;
      uploadedPaths.push({ bucket: PREVIEWS_BUCKET, path: previewPath });

      order++;

      insertedPhotos.push({
        id: photoId,
        session_id: sessionId,
        photographer_id: state.user.id,
        original_path: originalPath,
        preview_path: previewPath,
        file_name: file.name,
        file_size: file.size,
        mime_type: file.type,
        display_order: order,
        status: "ready"
      });
    }

    const { error: insertError } = await supabaseClient
      .from("photos")
      .insert(insertedPhotos);

    if (insertError) throw insertError;

    const { error: countError } = await supabaseClient
      .from("sessions")
      .update({
        photo_count: (existingPhotos?.length || 0) + insertedPhotos.length
      })
      .eq("id", sessionId);

    if (countError) {
      console.warn("Photo count update failed:", countError);
    }

    showMessage(
      message,
      `Successfully uploaded ${insertedPhotos.length} photos to ${gallery.title}.`,
      "success"
    );

    form.reset();
    await loadAdminGalleries();
    await loadUploadGalleryOptions();
    await loadAdminPhotoGrid(sessionId);

  } catch (error) {
    console.error("Photo upload:", error);

    if (insertedPhotos.length === 0 && uploadedPaths.length) {
      for (const item of uploadedPaths) {
        try {
          await supabaseClient.storage.from(item.bucket).remove([item.path]);
        } catch (cleanupError) {
          console.warn("Storage cleanup failed:", cleanupError);
        }
      }
    }

    showMessage(message, error.message || "Photo upload failed.", "error");
  } finally {
    setButtonLoading(button, false);
  }
}

function getExtension(filename) {
  const parts = filename.split(".");
  const extension = parts.length > 1 ? parts.pop().toLowerCase() : "jpg";
  return /^[a-z0-9]{1,8}$/.test(extension) ? extension : "jpg";
}

/* -------------------- ADMIN PHOTO GRID -------------------- */

async function loadAdminPhotoGrid(sessionId) {
  const container = $("#adminPhotoGrid");
  if (!container || !sessionId || !state.user) return;

  container.innerHTML = "<p>Loading photos...</p>";

  const { data, error } = await supabaseClient
    .from("photos")
    .select("*")
    .eq("session_id", sessionId)
    .neq("status", "deleted")
    .order("display_order", { ascending: true });

  if (error) {
    container.innerHTML = `<p class="error">${escapeHTML(error.message)}</p>`;
    return;
  }

  state.adminPhotos = data || [];

  if (!state.adminPhotos.length) {
    container.innerHTML = "<p>No photos in this gallery yet.</p>";
    return;
  }

  const cards = await Promise.all(state.adminPhotos.map(async photo => {
    const { data: signed, error: signedError } = await supabaseClient.storage
      .from(PREVIEWS_BUCKET)
      .createSignedUrl(photo.preview_path, SIGNED_URL_SECONDS);

    const imageUrl = signedError ? "" : signed?.signedUrl;

    return `
      <article class="admin-photo-card">
        ${imageUrl
          ? `<img src="${escapeHTML(imageUrl)}" alt="${escapeHTML(photo.file_name)}" loading="lazy">`
          : `<div class="photo-placeholder">Preview unavailable</div>`}
        <p>${escapeHTML(photo.file_name)}</p>
        <small>${escapeHTML(photo.status)}</small>
      </article>
    `;
  }));

  container.innerHTML = cards.join("");
}

/* -------------------- CUSTOMER GALLERY ACCESS -------------------- */

async function openCustomerGallery(event) {
  event.preventDefault();

  const form = event.currentTarget;
  const button = $("button[type='submit']", form);
  const message = $("#galleryAccessMessage");
  const code = $("#galleryCode")?.value.trim().toUpperCase();

  hideMessage(message);

  if (!code) {
    showMessage(message, "Enter your gallery code.", "error");
    return;
  }

  setButtonLoading(button, true, "Finding your photos...");

  try {
    const result = await callEdgeFunction("get-gallery", {
      code: code
    });

    if (!result.session) {
      throw new Error("Gallery not found.");
    }

    state.currentGallery = result.session;
    state.galleryPhotos = Array.isArray(result.photos) ? result.photos : [];
    state.selectedPhotoIds.clear();
    state.selectedPackage = null;
    state.currentOrderId = null;
    try {
      state.currentOrderId = localStorage.getItem("streetframe_last_order_id");
    } catch (storageError) {
      console.warn("Could not read the saved order reference:", storageError);
    }

    renderCustomerGallery();

    const content = $("#customerGalleryContent");
    if (content) {
      content.hidden = false;
      content.style.display = "block";
    }

    showMessage(
      message,
      state.galleryPhotos.length
        ? `Found ${state.galleryPhotos.length} photos.`
        : "Your photos are not here yet. Please open your link again a little later.",
      state.galleryPhotos.length ? "success" : "info"
    );

    content?.scrollIntoView({ behavior: "smooth", block: "start" });

  } catch (error) {
    console.error("Gallery request failed:", error);

    const explanation = error.message || "Could not load this gallery.";
    showMessage(message, explanation, "error");

  } finally {
    setButtonLoading(button, false);
  }
}

/* -------------------- CUSTOMER GALLERY DISPLAY -------------------- */

function getPhotoPreviewUrl(photo) {
  return (
    photo.preview_url ||
    photo.previewUrl ||
    photo.signed_url ||
    photo.signedUrl ||
    photo.url ||
    ""
  );
}

function renderCustomerGallery() {
  const gallery = state.currentGallery;
  const grid = $("#customerPhotoGrid");

  if (!gallery || !grid) return;

  const title = $("#customerGalleryTitle");
  const location = $("#customerGalleryLocation");
  const code = $("#customerGalleryCode");
  const count = $("#customerPhotoCount");

  if (title) title.textContent = gallery.title || "Your Gallery";
  if (location) location.textContent = gallery.location || "";
  if (code) code.textContent = gallery.session_code || gallery.code || "";
  if (count) count.textContent = `${state.galleryPhotos.length} photos`;

  const orderSection = $("#customerOrderSection");
  if (orderSection) {
    orderSection.hidden = false;
    showCustomerOrderReference(state.currentOrderId || $("#customerOrderReference")?.value || "");
  }

  if (!state.galleryPhotos.length) {
    grid.innerHTML = "<p>Your photos are not here yet. Please open your link again a little later.</p>";
    updateSelectionDisplay();
    return;
  }

  grid.innerHTML = state.galleryPhotos.map(photo => {
    const photoId = String(photo.id);
    const imageUrl = getPhotoPreviewUrl(photo);
    const selected = state.selectedPhotoIds.has(photoId);

    return `
      <div class="customer-photo ${selected ? "selected" : ""}" data-photo-id="${escapeHTML(photoId)}">
        <button type="button" class="photo-zoom" aria-label="View photo full screen">
          ${imageUrl
            ? `<img src="${escapeHTML(imageUrl)}" alt="Street photo" loading="lazy">`
            : `<span class="photo-placeholder">Preview unavailable</span>`}
          <span class="photo-zoom-icon" aria-hidden="true">⤢ View</span>
        </button>
        <button type="button" class="photo-selection-indicator" aria-pressed="${selected}">
          ${selected ? "✓ Selected" : "Select"}
        </button>
      </div>
    `;
  }).join("");

  $$(".customer-photo", grid).forEach((card, index) => {
    $(".photo-zoom", card).addEventListener("click", () => openLightbox(index));
    $(".photo-selection-indicator", card).addEventListener("click", () => {
      togglePhotoSelection(card.dataset.photoId);
    });
  });

  updateSelectionDisplay();
}

// How many photos each price covers. "50" (all photos) is chosen with its own button.
const COUNT_TO_PACKAGE = { 1: "5", 3: "10", 10: "25" };

function packageFromSelection() {
  state.selectedPackage = COUNT_TO_PACKAGE[state.selectedPhotoIds.size] || null;
}

function togglePhotoSelection(photoId) {
  if (state.selectedPackage === "50") {
    // Leaving "all photos": start picking one by one from this photo.
    state.selectedPhotoIds = new Set([photoId]);
  } else if (state.selectedPhotoIds.has(photoId)) {
    state.selectedPhotoIds.delete(photoId);
  } else if (state.selectedPhotoIds.size >= 10) {
    showToast("10 photos is the most you can pick one by one. Choose all photos instead.");
    return;
  } else {
    state.selectedPhotoIds.add(photoId);
  }

  packageFromSelection();
  hideMessage($("#checkoutMessage"));
  updateSelectionDisplay();
}

function paintSelection() {
  $$(".customer-photo").forEach(button => {
    const selected = state.selectedPhotoIds.has(button.dataset.photoId);
    button.classList.toggle("selected", selected);
    const indicator = $(".photo-selection-indicator", button);
    if (indicator) {
      indicator.textContent = selected ? "✓ Selected" : "Select";
      indicator.setAttribute("aria-pressed", String(selected));
    }
  });
  paintLightbox();
}

/* -------------------- FULL SCREEN PREVIEW -------------------- */

let lightboxIndex = 0;

function paintLightbox() {
  const box = $("#lightbox");
  const photo = state.galleryPhotos[lightboxIndex];
  if (!box || box.hidden || !photo) return;

  const image = $("#lightboxImage");
  const url = getPhotoPreviewUrl(photo);
  if (image.getAttribute("src") !== url) image.src = url;

  const selected = state.selectedPhotoIds.has(String(photo.id));
  const button = $("#lightboxSelect");
  button.textContent = selected ? "✓ Selected" : "Select this photo";
  button.classList.toggle("selected", selected);

  const picked = state.selectedPackage === "50" ? 0 : state.selectedPhotoIds.size;
  $("#lightboxCounter").textContent =
    `${lightboxIndex + 1} / ${state.galleryPhotos.length}${picked ? ` · ${picked} selected` : ""}`;

  // "Buy this photo" only when it cannot silently drop other chosen photos.
  const buy = $("#sfBuyThis");
  if (buy) {
    const size = state.selectedPhotoIds.size;
    buy.hidden = !(size === 0 || (size === 1 && selected));
  }
}

function openLightbox(index) {
  lightboxIndex = index;
  $("#lightbox").hidden = false;
  document.body.style.overflow = "hidden";
  paintLightbox();
}

function closeLightbox() {
  const box = $("#lightbox");
  if (!box || box.hidden) return;
  box.hidden = true;
  document.body.style.overflow = "";
}

function stepLightbox(step) {
  const total = state.galleryPhotos.length;
  if (!total) return;
  lightboxIndex = (lightboxIndex + step + total) % total;
  paintLightbox();
}

function setupLightbox() {
  const box = $("#lightbox");
  if (!box) return;

  $("#lightboxClose").addEventListener("click", closeLightbox);
  $("#lightboxPrev").addEventListener("click", () => stepLightbox(-1));
  $("#lightboxNext").addEventListener("click", () => stepLightbox(1));
  $("#lightboxSelect").addEventListener("click", () => {
    const photo = state.galleryPhotos[lightboxIndex];
    if (!photo) return;
    togglePhotoSelection(String(photo.id));
  });

  box.addEventListener("click", event => {
    if (event.target === box) closeLightbox();
  });
  document.addEventListener("keydown", event => {
    if (box.hidden) return;
    if (event.key === "Escape") closeLightbox();
    if (event.key === "ArrowLeft") stepLightbox(-1);
    if (event.key === "ArrowRight") stepLightbox(1);
  });
  window.addEventListener("popstate", closeLightbox);

  let startX = null;
  box.addEventListener("touchstart", event => {
    startX = event.touches.length === 1 ? event.touches[0].clientX : null;
  }, { passive: true });
  box.addEventListener("touchend", event => {
    if (startX === null) return;
    const moved = event.changedTouches[0].clientX - startX;
    if (Math.abs(moved) > 60) stepLightbox(moved < 0 ? 1 : -1);
    startX = null;
  }, { passive: true });
}

// The next step worth offering for the current selection. Every claim matches the price list.
function nextOffer(count, total) {
  if (count === 1 && total >= 3) return "2 more for just €5";
  if (count === 2 && total >= 3) return "Pick 1 more — 3 photos for €10";
  if (count === 3 && total >= 10) return "7 more for €15";
  if (count > 3 && count < 10) {
    return total >= 10 ? `Pick ${10 - count} more: 10 photos, €2.50 each` : "";
  }
  if (count === 10 && total > 10) return `All ${total} photos for €25 more`;
  return "";
}

function updateSelectionSummary() {
  const full = state.selectedPackage === "50";
  const packageInfo = PACKAGES[state.selectedPackage];
  const count = state.selectedPhotoIds.size;
  const total = state.galleryPhotos.length;
  const ready = Boolean(packageInfo) && count > 0;

  let title = "No photos selected";
  let status = "Tap the photos you love.";
  let progress = 0;

  if (full) {
    title = `All ${total} photos · €50`;
    status = "Every photo in this gallery is included.";
    progress = 1;
  } else if (count) {
    const goal = count > 3 && total >= 10 ? 10 : Math.max(count, Math.min(3, total));
    title = packageInfo
      ? `${packageInfo.label} · €${packageInfo.price}`
      : `${count} photos`;
    const small = !ready && goal === count; // no bigger price fits this gallery
    status = small ? `${count} selected` : `${count} of ${goal} selected${ready ? " ✓" : ""}`;
    progress = small ? 0 : count / goal;
  }

  const set = (selector, text) => {
    const element = $(selector);
    if (element && element.textContent !== text) element.textContent = text;
  };
  set("#selectionBarTitle", title);
  set("#selectionBarStatus", status);
  set("#selectionHint", "Tap the photos you love.");
  set("#sfOffer", full ? "" : nextOffer(count, total));

  const meter = $("#sfMeter");
  if (meter) {
    meter.parentElement.hidden = !progress;
    meter.style.width = `${Math.min(1, progress) * 100}%`;
  }

  // 4-9 photos have no price of their own: offer a way to buy three.
  const three = $("#sfThree");
  if (three) three.hidden = !(count > 3 && count < 10 && !full);

  const all = $("#sfAll");
  if (all) {
    all.hidden = full || total <= 10;
    const text = `All ${total} photos · €50 · €${(50 / total || 0).toFixed(2)} each`;
    if (all.textContent !== text) all.textContent = text;
  }

  const barButton = $("#selectionBarButton");
  if (barButton) {
    barButton.hidden = !ready;
    barButton.disabled = !ready;
    const text = ready ? `Buy · €${packageInfo.price}` : "Continue";
    if (barButton.textContent !== text) barButton.textContent = text;
  }
  const payButton = $("#createCustomerOrder");
  if (payButton) payButton.disabled = !ready;
}

function updateSelectionDisplay() {
  const selectedCount = $("#selectedPhotoCount");
  if (selectedCount) {
    selectedCount.textContent = `${state.selectedPhotoIds.size} selected`;
  }

  const clearButton = $("#clearPhotoSelection");
  if (clearButton) {
    clearButton.disabled = state.selectedPhotoIds.size === 0;
  }

  paintSelection();
  updatePackageSelection();
  updateSelectionSummary();
}

function clearPhotoSelection() {
  state.selectedPhotoIds.clear();
  state.selectedPackage = null;

  $$(".customer-photo").forEach(button => {
    button.classList.remove("selected");
    button.setAttribute("aria-pressed", "false");
    const indicator = $(".photo-selection-indicator", button);
    if (indicator) indicator.textContent = "+";
  });

  updateSelectionDisplay();
}

/* -------------------- CUSTOMER PACKAGES -------------------- */

function selectPackage(packageKey) {
  if (!PACKAGES[packageKey]) return;

  if (packageKey !== "50") {
    showToast("Just tap the photos you love. The price follows.");
    $("#customerPhotoGrid")?.scrollIntoView({ behavior: "smooth", block: "start" });
    return;
  }

  state.selectedPackage = "50";
  state.selectedPhotoIds = new Set(state.galleryPhotos.map(photo => String(photo.id)));
  updateSelectionDisplay();

  const message = $("#checkoutMessage");
  hideMessage(message);
}

function updatePackageSelection() {
  $$("[data-package]").forEach(card => {
    const selected = card.dataset.package === state.selectedPackage;
    card.classList.toggle("selected", selected);
    card.setAttribute("aria-pressed", String(selected));

    // A package is unavailable when the gallery has fewer photos than it needs.
    const needed = PACKAGES[card.dataset.package]?.photos;
    const available = state.galleryPhotos.length;
    const unavailable = available === 0 || (needed !== null && needed > available);
    card.disabled = unavailable;
    card.style.opacity = unavailable ? "0.4" : "";
    card.title = unavailable ? "Not enough photos in this gallery" : "";
  });

}

function validatePackageSelection() {
  const key = state.selectedPackage;
  const packageInfo = PACKAGES[key];

  if (!packageInfo) {
    throw new Error("Choose 1, 3 or 10 photos, or all of them.");
  }

  const availableIds = state.galleryPhotos.map(photo => String(photo.id));

  if (!availableIds.length) {
    throw new Error("There are no photos available to purchase.");
  }

  if (key === "50") {
    return availableIds;
  }

  const selected = Array.from(state.selectedPhotoIds);

  if (selected.length !== packageInfo.photos) {
    throw new Error(
      `Please select exactly ${packageInfo.photos} photo(s) for this package.`
    );
  }

  if (selected.some(id => !availableIds.includes(id))) {
    throw new Error("Your selection contains an invalid photo.");
  }

  return selected;
}

/* -------------------- EASY BUYING -------------------- */

const INSTAGRAM_ICON = // Font Awesome Free brands icon, CC BY 4.0, fontawesome.com
  '<svg fill="currentColor" aria-hidden="true" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 448 512"><path fill="currentColor" d="M224.3 141a115 115 0 1 0 -.6 230 115 115 0 1 0 .6-230zm-.6 40.4a74.6 74.6 0 1 1 .6 149.2 74.6 74.6 0 1 1 -.6-149.2zm93.4-45.1a26.8 26.8 0 1 1 53.6 0 26.8 26.8 0 1 1 -53.6 0zm129.7 27.2c-1.7-35.9-9.9-67.7-36.2-93.9-26.2-26.2-58-34.4-93.9-36.2-37-2.1-147.9-2.1-184.9 0-35.8 1.7-67.6 9.9-93.9 36.1s-34.4 58-36.2 93.9c-2.1 37-2.1 147.9 0 184.9 1.7 35.9 9.9 67.7 36.2 93.9s58 34.4 93.9 36.2c37 2.1 147.9 2.1 184.9 0 35.9-1.7 67.7-9.9 93.9-36.2 26.2-26.2 34.4-58 36.2-93.9 2.1-37 2.1-147.8 0-184.8zM399 388c-7.8 19.6-22.9 34.7-42.6 42.6-29.5 11.7-99.5 9-132.1 9s-102.7 2.6-132.1-9c-19.6-7.8-34.7-22.9-42.6-42.6-11.7-29.5-9-99.5-9-132.1s-2.6-102.7 9-132.1c7.8-19.6 22.9-34.7 42.6-42.6 29.5-11.7 99.5-9 132.1-9s102.7-2.6 132.1 9c19.6 7.8 34.7 22.9 42.6 42.6 11.7 29.5 9 99.5 9 132.1s2.7 102.7-9 132.1z"/></svg>';

function goToPayment() {
  $("#checkoutPanel")?.scrollIntoView({ behavior: "instant", block: "center" });
  $("#customerEmail")?.focus({ preventScroll: true });
}

// "How it works" in four steps, matching the way buying works now.
function setupHowItWorks() {
  const grid = $("#how-it-works .steps-grid");
  if (!grid) return;
  const steps = [
    ["⌕", "Type your code", "Type your code or scan your QR. Your moments are waiting!"],
    ["♡", "Tap what you love", "That smile, that hug, that look. Pick the photos that make you feel it all again."],
    ["✓", "Pay securely", "Add your email and pay on SumUp's secure page. Your card details never touch our site."],
    ["✉", "Get your originals", "Your original photos land in your inbox within 3 hours of payment, with no watermark."]
  ];
  grid.classList.remove("six-steps");
  grid.innerHTML = steps.map(([icon, title, text], index) => `
    <article class="step-card">
      <span class="step-number">0${index + 1}</span>
      <div class="step-icon">${icon}</div>
      <h3>${title}</h3>
      <p>${text}</p>
    </article>`).join("");

  const heading = grid.parentElement.querySelector(".section-heading");
  if (heading) {
    const eyebrow = heading.querySelector(".eyebrow");
    const title = eyebrow?.nextElementSibling;
    if (eyebrow) eyebrow.textContent = "HOW IT WORKS";
    if (title) title.textContent = "Easy as a smile 📸";
  }
}

function setupEasyBuying() {
  const style = document.createElement("style");
  style.textContent = `
    .package-step .section-heading { display:none; }
    .package-step .package-grid { display:grid; grid-template-columns:repeat(4,1fr); gap:8px; }
    .package-step .package-card { min-width:0; min-height:0; padding:14px 2px 10px; gap:0; justify-content:flex-start; line-height:1.2; }
    .package-step .sf-qty { font:700 1.7rem/1.1 'Playfair Display', serif; color:var(--text); }
    .package-step [data-package="50"] .sf-qty { font-size:1.15rem; line-height:1.63; }
    .package-step .sf-unit { font-size:0.72rem; color:var(--muted); }
    .package-step .package-card .sf-price { margin:10px 0 0; padding:5px 0; width:calc(100% - 12px);
      border-top:1px solid var(--border); font:700 1.05rem var(--font-body); color:var(--accent-dark); }
    .step-heading .eyebrow { display:none; }
    .selection-bar { flex-wrap:wrap; gap:8px 14px; }
    .selection-bar [hidden], #sfBuyThis[hidden] { display:none !important; }
    .sf-meter { width:100%; height:8px; border-radius:9px; background:#eee8dc; overflow:hidden; }
    .sf-meter i { display:block; height:100%; background:var(--accent); }
    #sfOffer { width:100%; color:var(--accent-dark, #7a552c); font-weight:700; font-size:0.95rem; margin:0; }
    #sfOffer:empty { display:none; }
    .sf-extra { width:100%; display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; }
    #sfThree { border:0; background:none; padding:8px 0; text-decoration:underline; color:var(--muted);
      font:inherit; cursor:pointer; }
    #sfAll { margin-left:auto; border:1px solid var(--accent); border-radius:999px; background:#fbf6ec;
      color:var(--accent-dark, #7a552c); padding:10px 14px; font:700 0.85rem var(--font-body); cursor:pointer; }
    #sfBuyThis { width:min(320px,86vw); border:0; border-radius:999px; background:var(--accent);
      color:#fff; padding:16px; font:700 1.05rem var(--font-body); cursor:pointer; flex:none; }
    .sf-social { display:inline-flex; align-items:center; justify-content:center; width:48px; height:48px;
      border-radius:50%; border:1px solid var(--accent); color:var(--accent); }
    .sf-social svg { width:26px; height:26px; }
    .lightbox img { max-height:calc(100% - 215px); }
  `;
  document.head.appendChild(style);

  // Compact price cards: number of photos, then the price.
  [["5", "1", "photo"], ["10", "3", "photos"], ["25", "10", "photos"], ["50", "All", "photos"]].forEach(([key, qty, unit]) => {
    const card = $(`.package-step [data-package="${key}"]`);
    if (card) card.innerHTML = `<span class="sf-qty">${qty}</span><span class="sf-unit">${unit}</span><strong class="sf-price">€${PACKAGES[key].price}</strong>`;
  });

  $$('a[href*="instagram.com"]').forEach(link => {
    link.classList.add("sf-social");
    link.setAttribute("aria-label", "Instagram");
    link.removeAttribute("style");
    link.innerHTML = INSTAGRAM_ICON;
  });

  const bar = $(".selection-bar");
  if (bar) {
    bar.insertAdjacentHTML("beforeend", `
      <div class="sf-meter" hidden><i id="sfMeter"></i></div>
      <p id="sfOffer"></p>
      <div class="sf-extra">
        <button type="button" id="sfThree" hidden>Buy 3 for €10</button>
        <button type="button" id="sfAll" hidden></button>
      </div>`);
    $("#sfAll").addEventListener("click", () => selectPackage("50"));
    $("#sfThree").addEventListener("click", () => {
      state.selectedPhotoIds = new Set(Array.from(state.selectedPhotoIds).slice(0, 3));
      packageFromSelection();
      updateSelectionDisplay();
      showToast("Your first 3 photos are selected.");
    });
  }

  const actions = $("#lightboxSelect")?.parentElement;
  if (actions) {
    const buy = document.createElement("button");
    buy.type = "button";
    buy.id = "sfBuyThis";
    buy.textContent = "Buy this photo · €5";
    actions.before(buy);
    buy.addEventListener("click", () => {
      const photo = state.galleryPhotos[lightboxIndex];
      if (!photo) return;
      state.selectedPhotoIds = new Set([String(photo.id)]);
      packageFromSelection();
      updateSelectionDisplay();
      closeLightbox();
      goToPayment();
    });
  }

  const note = $(".checkout-note");
  if (note) note.textContent = "🔒 Originals without watermark, by email, within 3 hours of payment.";

  updateSelectionSummary();
}

/* -------------------- CUSTOMER ORDER / SUMUP -------------------- */

async function createCustomerOrder() {
  const button = $("#createCustomerOrder");
  const message = $("#checkoutMessage");

  if (createCustomerOrder.busy) return;
  createCustomerOrder.busy = true;

  hideMessage(message);

  try {
    if (!state.currentGallery) {
      throw new Error("Open a gallery first.");
    }

    const photoIds = validatePackageSelection();
    const packageKey = state.selectedPackage;
    const customerEmail = $("#customerEmail")?.value.trim() || "";
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail)) {
      $("#customerEmail")?.focus();
      throw new Error("Enter a valid email address. Your photos are sent there.");
    }

    setButtonLoading(button, true, "Preparing payment...");

    const result = await callEdgeFunction("manage-orders", {
      action: "create-order",
      sessionCode:
        state.currentGallery.session_code ||
        state.currentGallery.code,
      package: packageKey,
      photoIds,
      customerEmail,
      language
    });

    if (!result.orderId) {
      throw new Error("The server did not return an order reference.");
    }

    const paymentUrl =
      result.paymentUrl ||
      result.payment_url ||
      SUMUP_LINKS[packageKey];

    if (!paymentUrl) {
      throw new Error("The payment link is unavailable.");
    }

    state.currentOrderId = result.orderId;
    try {
      localStorage.setItem("streetframe_last_order_id", result.orderId);
    } catch (storageError) {
      console.warn("Could not save order reference locally:", storageError);
    }
    showCustomerOrderReference(result.orderId);

    // One tap: go straight to SumUp in the same tab. The photos arrive by email.
    showMessage(message, "Opening SumUp...", "success");
    window.location.assign(paymentUrl);

  } catch (error) {
    console.error("Create order:", error);
    showMessage(message, error.message || "Could not create your order.", "error");
    setButtonLoading(button, false);
  } finally {
    createCustomerOrder.busy = false;
  }
}

/* -------------------- CUSTOMER DOWNLOADS -------------------- */

function showCustomerOrderReference(orderId) {
  const section = $("#customerOrderSection");
  const button = $("#downloadPurchasedPhotos");
  if (!section || !button) return;

  section.hidden = false;
  let input = $("#customerOrderReference");

  if (!input) {
    const wrapper = document.createElement("div");
    wrapper.className = "form-group order-reference-entry";
    const label = document.createElement("label");
    label.htmlFor = "customerOrderReference";
    label.textContent = "Order reference";
    input = document.createElement("input");
    input.id = "customerOrderReference";
    input.type = "text";
    input.autocomplete = "off";
    input.placeholder = "Paste your order reference";
    wrapper.append(label, input);
    button.parentNode.insertBefore(wrapper, button);
  }

  input.value = orderId || "";
  const message = $("#downloadMessage");
  if (orderId && message) {
    showMessage(message, `Keep this order reference: ${orderId}. After payment is confirmed, return here and select Access my downloads.`, "info");
  }
}

function restoreCustomerOrderReference() {
  try {
    const orderId = localStorage.getItem("streetframe_last_order_id");
    if (orderId) showCustomerOrderReference(orderId);
  } catch (error) {
    console.warn("Could not restore the saved order reference:", error);
  }
}

async function requestCustomerDownloads(orderId) {
  if (!orderId) {
    showMessage($("#downloadMessage"), "Enter your order reference.", "error");
    return;
  }
  watchOrder(orderId);
}

// Checks the order every few seconds and shows the photos as soon as it is paid.
function watchOrder(orderId) {
  clearTimeout(watchOrder.timer);
  if (!orderId) return;
  let attempts = 0;
  const message = $("#downloadMessage");

  const check = async () => {
    attempts += 1;
    try {
      const result = await callEdgeFunction("manage-orders", { action: "get-downloads", orderId });
      renderDownloads(result.downloads || []);
      $("#customerOrderSection")?.scrollIntoView({ behavior: "smooth" });
      return;
    } catch (error) {
      if (!String(error.message).includes("HTTP 403")) {
        showMessage(message, error.message, "error");
        return;
      }
      showMessage(message, "Waiting for payment confirmation. Keep this page open, or come back later with the same link.", "info");
    }
    if (attempts < 180) watchOrder.timer = setTimeout(check, attempts < 24 ? 5000 : 20000);
  };

  check();
}

function renderDownloads(downloads) {
  const container = $("#downloadList");
  if (!container) return;
  container.innerHTML = downloads.map(item => `
    <figure style="margin:0 0 24px;text-align:center">
      <img src="${escapeHTML(item.downloadUrl)}" alt="${escapeHTML(item.fileName)}" loading="lazy"
        style="display:block;width:100%;max-width:480px;margin:0 auto 10px;border-radius:12px">
      <a class="button button-primary" href="${escapeHTML(item.downloadUrl)}">Download photo</a>
    </figure>
  `).join("");
  showMessage($("#downloadMessage"), `Payment confirmed. ${downloads.length} original photo(s) are ready.`, "success");
}

// Opens the customer's order when they return from payment or reopen the link.
function openOrderFromLink() {
  const orderId = new URLSearchParams(window.location.search).get("order");
  if (!orderId) return;
  navigateTo("customer-gallery", false);
  // The order section sits inside the customer page, so it works without the gallery code.
  showCustomerOrderReference(orderId);
  watchOrder(orderId);
}

/* -------------------- ADMIN DASHBOARD -------------------- */

async function loadAdminDashboard() {
  if (!state.isAdmin) return;

  await Promise.allSettled([
    loadAdminGalleries(),
    loadUploadGalleryOptions(),
    loadAdminOrders()
  ]);

  const selectedGallery = $("#uploadSessionSelect")?.value;
  if (selectedGallery) {
    await loadAdminPhotoGrid(selectedGallery);
  }
}

function setupAdminTabs() {
  $$("[data-admin-tab]").forEach(tab => {
    tab.addEventListener("click", async () => {
      const target = tab.dataset.adminTab;

      $$("[data-admin-tab]").forEach(item => {
        item.classList.toggle("active", item === tab);
      });

      $$("[data-admin-panel]").forEach(panel => {
        panel.classList.toggle(
          "active",
          panel.dataset.adminPanel === target
        );
      });

      if (target === "galleries") {
        await loadAdminGalleries();
      }

      if (target === "upload") {
        await loadUploadGalleryOptions();
        const sessionId = $("#uploadSessionSelect")?.value;
        if (sessionId) await loadAdminPhotoGrid(sessionId);
      }

      if (target === "orders") {
        await loadAdminOrders();
      }
    });
  });
}

/* -------------------- ADMIN ORDERS -------------------- */

const PACKAGE_NAMES = {
  single: "Single · 1 photo",
  three: "Small set · 3 photos",
  ten: "Collection · 10 photos",
  full_session: "Full session · all photos"
};

let orderFilter = "waiting";

// Repeated taps on the pay button made identical orders: show them as one.
function groupOrders(orders) {
  const groups = new Map();
  orders.forEach(order => {
    const items = order.order_items || order.items || [];
    const key = [
      order.session_id,
      String(order.customer_email || order.id).toLowerCase(),
      order.total_cents,
      items.map(item => item.photo_id).sort().join(",")
    ].join("|");
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(order);
  });

  // Orders arrive newest first; the newest one is the one the customer's page is waiting on.
  // Every paid order stays visible; unpaid repeats of a paid one are hidden.
  return Array.from(groups.values()).flatMap(list => {
    const paid = list.filter(order => order.payment_status === "paid");
    return paid.length
      ? paid.map(order => ({ order, attempts: 1, paid: true }))
      : [{ order: list[0], attempts: list.length, paid: false }];
  });
}

function shortTime(value) {
  if (!value) return "—";
  return new Date(value).toLocaleString("en-GB", {
    day: "numeric", month: "short", hour: "2-digit", minute: "2-digit"
  });
}

function orderCard(group) {
  const { order, attempts, paid } = group;
  const items = order.order_items || order.items || [];
  const amount = `€${(Number(order.total_cents || 0) / 100).toFixed(2)}`;
  const opened = order.fulfillment_status === "delivered";
  const names = items.map(item => item.photos?.file_name).filter(Boolean);

  return `
    <article class="sf-order ${paid ? "is-paid" : "is-waiting"}">
      <div class="sf-order-top">
        <span class="sf-amount">${amount}</span>
        <span class="sf-badge">${paid ? (opened ? "✓ Paid · downloads opened" : "✓ Paid") : "Check in SumUp"}</span>
      </div>
      <p class="sf-gallery">${escapeHTML(order.sessions?.title || "—")}</p>
      <p class="sf-line">Code <strong>${escapeHTML(order.sessions?.session_code || "—")}</strong></p>
      <p class="sf-line">${escapeHTML(order.customer_email || "No email")}</p>
      <p class="sf-line">${escapeHTML(PACKAGE_NAMES[items[0]?.package_type] || "Package")} · ${escapeHTML(shortTime(order.created_at))}</p>
      ${attempts > 1 ? `<p class="sf-note">Customer pressed pay ${attempts} times. Shown here as one order.</p>` : ""}
      <details>
        <summary>Show photo names (${items.length})</summary>
        <p class="sf-line">${escapeHTML(names.join(", ") || "—")}</p>
      </details>
      ${paid
        ? `<button type="button" class="button button-secondary" data-confirm-order="${escapeHTML(order.id)}" data-resend="1">Send email again</button>`
        : `<button type="button" class="button button-primary" data-confirm-order="${escapeHTML(order.id)}"
             data-amount="${amount}" data-email="${escapeHTML(order.customer_email || "")}">Money received · send photos</button>`}
    </article>
  `;
}

function renderAdminOrders() {
  const container = $("#adminOrdersList");
  if (!container) return;

  const groups = groupOrders(
    state.adminOrders.filter(order => ["pending", "paid"].includes(order.payment_status))
  );
  const waiting = groups.filter(group => !group.paid);
  const paid = groups.filter(group => group.paid);
  const shown = orderFilter === "paid" ? paid : waiting;

  container.innerHTML = `
    <div class="sf-filters">
      <button type="button" data-order-filter="waiting" class="${orderFilter === "waiting" ? "active" : ""}">To check (${waiting.length})</button>
      <button type="button" data-order-filter="paid" class="${orderFilter === "paid" ? "active" : ""}">Paid (${paid.length})</button>
    </div>
    ${shown.length
      ? shown.map(orderCard).join("")
      : `<p class="sf-line">${orderFilter === "paid" ? "No paid orders yet." : "Nothing to check right now."}</p>`}
  `;

  $$("[data-order-filter]", container).forEach(button => {
    button.addEventListener("click", () => {
      orderFilter = button.dataset.orderFilter;
      renderAdminOrders();
    });
  });

  $$("[data-confirm-order]", container).forEach(button => {
    button.addEventListener("click", () => {
      if (button.dataset.resend) resendPhotos(button.dataset.confirmOrder, button);
      else confirmAdminOrder(button.dataset.confirmOrder, button);
    });
  });
}

async function loadAdminOrders() {
  const container = $("#adminOrdersList");
  if (!container || !state.isAdmin) return;

  container.innerHTML = "<p>Loading orders...</p>";

  try {
    const result = await callAdminFunction("admin-list-orders");
    state.adminOrders = result.orders || [];
    renderAdminOrders();
  } catch (error) {
    console.error("Admin orders:", error);
    container.innerHTML = `<p class="error">${escapeHTML(error.message)}</p>`;
  }
}

async function confirmAdminOrder(orderId, button) {
  const confirmed = window.confirm(
    `Did you see ${button.dataset.amount} in SumUp for ${button.dataset.email || "this customer"}?\n\nOK = the photos are emailed now.`
  );

  if (!confirmed) return;

  setButtonLoading(button, true, "Confirming...");

  try {
    const result = await callAdminFunction("admin-confirm-order", {
      orderId,
      verificationNote: "Manually verified in SumUp"
    });

    alert(result.emailSent
      ? "Payment confirmed. The photos were emailed to the customer."
      : `Payment confirmed, but the email was NOT sent: ${result.emailError || "unknown error"}`);
    await loadAdminOrders();

  } catch (error) {
    console.error("Confirm payment:", error);
    alert("Could not confirm payment: " + error.message);
    setButtonLoading(button, false);
  }
}

async function resendPhotos(orderId, button) {
  setButtonLoading(button, true, "Sending...");
  try {
    const result = await callAdminFunction("admin-confirm-order", { orderId });
    alert(result.emailSent ? "Email sent." : `Email NOT sent: ${result.emailError || "unknown error"}`);
  } catch (error) {
    alert("Could not send the email: " + error.message);
  }
  setButtonLoading(button, false);
}

/* -------------------- EVENT LISTENERS -------------------- */

function setupEventListeners() {
  $("#adminLoginForm")?.addEventListener("submit", loginAdmin);
  $("#adminLogoutButton")?.addEventListener("click", logoutAdmin);

  $("#sessionCreateForm")?.addEventListener("submit", createGallery);
  $("#uploadPhotoForm")?.addEventListener("submit", uploadPhotos);

  $("#uploadSessionSelect")?.addEventListener("change", async event => {
    await loadAdminPhotoGrid(event.target.value);
  });

  $("#galleryAccessForm")?.addEventListener("submit", openCustomerGallery);

  $("#clearPhotoSelection")?.addEventListener("click", clearPhotoSelection);

  $$("[data-package]").forEach(card => {
    card.addEventListener("click", () => {
      selectPackage(card.dataset.package);
    });
  });

  const payButton = $("#createCustomerOrder");
  if (payButton) {
    payButton.textContent = "Pay with SumUp";
    payButton.addEventListener("click", createCustomerOrder);
    // Coming back from SumUp with the Back button must leave the button usable.
    window.addEventListener("pageshow", event => {
      if (!event.persisted || !payButton.disabled) return;
      setButtonLoading(payButton, false);
      hideMessage($("#checkoutMessage"));
    });
  }
  $("#selectionBarButton")?.addEventListener("click", goToPayment);

  $("#downloadPurchasedPhotos")?.addEventListener("click", () => {
    requestCustomerDownloads($("#customerOrderReference")?.value.trim());
  });

  $("#refreshSessionsButton")?.addEventListener("click", loadAdminGalleries);
  $("#refreshOrdersButton")?.addEventListener("click", loadAdminOrders);

  setupLightbox();
  setupAdminTabs();
}

/* -------------------- QUICK CLIENT (NEW CLIENT + QR) -------------------- */

const QR_LIBRARY_URL =
  "https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.min.js";

function customerLink(code) {
  return `${window.location.origin}/?code=${encodeURIComponent(code)}#customer-gallery`;
}

// A link from the QR code opens the customer's gallery without typing anything.
function openGalleryFromLink() {
  const code = new URLSearchParams(window.location.search).get("code");
  const input = $("#galleryCode");
  if (!code || !input) return;
  navigateTo("customer-gallery", false);
  input.value = code.trim().toUpperCase();
  $("#galleryAccessForm")?.requestSubmit();
}

let qrLibrary = null;

function loadQrLibrary() {
  if (window.qrcode) return Promise.resolve();
  if (!qrLibrary) {
    qrLibrary = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = QR_LIBRARY_URL;
      script.onload = resolve;
      script.onerror = () => {
        qrLibrary = null;
        script.remove();
        reject(new Error("QR library did not load."));
      };
      document.head.appendChild(script);
    });
  }
  return qrLibrary;
}

async function showClientCard(gallery) {
  $("#sfClientCard")?.remove();

  const link = customerLink(gallery.session_code);
  const card = document.createElement("div");
  card.id = "sfClientCard";
  card.className = "sf-overlay";
  card.setAttribute("role", "dialog");
  card.setAttribute("aria-modal", "true");
  card.innerHTML = `
    <div class="sf-sheet">
      <p class="sf-title">${escapeHTML(gallery.title)}</p>
      <p class="sf-hint">Scan or photograph this screen. Your photos will appear here after editing.</p>
      <p class="sf-hint">Escanea o fotografía esta pantalla. Tus fotos aparecerán aquí después de editarlas.</p>
      <div class="sf-qr">Loading QR code...</div>
      <p class="sf-hint">Or enter this code on the website</p>
      <p class="sf-code">${escapeHTML(gallery.session_code)}</p>
      <button type="button" class="button button-primary" data-sf="close">Done, I will add photos later</button>
      <button type="button" class="button button-secondary" data-sf="share">Send link</button>
      <button type="button" class="button button-secondary" data-sf="add">Add photos now</button>
    </div>`;
  document.body.appendChild(card);

  $("[data-sf='close']", card).addEventListener("click", () => card.remove());
  $("[data-sf='add']", card).addEventListener("click", () => {
    addPhotosTo(gallery.id);
  });
  $("[data-sf='share']", card).addEventListener("click", async () => {
    try {
      if (navigator.share) {
        await navigator.share({ title: "Your STREETFRAME photos", url: link });
      } else {
        await navigator.clipboard.writeText(link);
        showToast("Link copied.");
      }
    } catch (error) {
      if (error.name !== "AbortError") window.prompt("Copy this link:", link);
    }
  });

  const box = $(".sf-qr", card);
  try {
    await loadQrLibrary();
    const qr = window.qrcode(0, "M");
    qr.addData(link);
    qr.make();
    box.innerHTML = qr.createSvgTag(8, 16);
    const svg = $("svg", box);
    if (svg) {
      svg.removeAttribute("width");
      svg.removeAttribute("height");
    }
  } catch (error) {
    console.error("QR code:", error);
    box.textContent = "QR code unavailable. Use the code below.";
  }
}

// Opens the photo picker and uploads straight into the chosen gallery.
function addPhotosTo(galleryId) {
  const upload = $("#uploadPhotoForm");
  const select = $("#uploadSessionSelect");
  const target = $("#photoFiles");
  const gallery = state.adminGalleries.find(item => item.id === galleryId);
  if (!upload || !select || !target || !gallery) return;

  if ($("button[type='submit']", upload)?.disabled) {
    showToast("Please wait, photos are still uploading.");
    return;
  }

  // A new picker each time, so photos can never go to a previously chosen client.
  const picker = document.createElement("input");
  picker.type = "file";
  picker.id = "sfPicker";
  picker.accept = target.accept;
  picker.multiple = true;
  picker.hidden = true;
  $("#sfPicker")?.remove();
  document.body.appendChild(picker);

  picker.addEventListener("change", () => {
    if (!picker.files.length) return;

    const count = picker.files.length;
    if (!window.confirm(`Upload ${count} photo(s) to "${gallery.title}" (${gallery.session_code})?`)) {
      picker.remove();
      return;
    }

    $("#sfClientCard")?.remove();
    $$("[data-admin-tab]").forEach(tab => {
      tab.classList.toggle("active", tab.dataset.adminTab === "upload");
    });
    $$("[data-admin-panel]").forEach(panel => {
      panel.classList.toggle("active", panel.dataset.adminPanel === "upload");
    });

    if (!Array.from(select.options).some(option => option.value === gallery.id)) {
      select.add(new Option(`${gallery.title} (${gallery.session_code})`, gallery.id));
    }
    select.value = gallery.id;
    target.files = picker.files;
    picker.remove();
    upload.requestSubmit();
    $("#uploadMessage")?.scrollIntoView({ behavior: "smooth", block: "center" });
  });

  picker.click();
}

function bindQuickActions(container) {
  $$("[data-add-photos]", container).forEach(button => {
    button.addEventListener("click", () => addPhotosTo(button.dataset.addPhotos));
  });
  $$("[data-show-code]", container).forEach(button => {
    button.addEventListener("click", () => {
      const gallery = state.adminGalleries.find(
        item => item.id === button.dataset.showCode
      );
      if (gallery) showClientCard(gallery);
    });
  });
}

function createQuickClient(button) {
  if (!state.isAdmin || !state.user) {
    showToast("Please log in as administrator.");
    return;
  }

  $("#sfNewForm")?.remove();
  const overlay = document.createElement("div");
  overlay.id = "sfNewForm";
  overlay.className = "sf-overlay";
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");
  overlay.innerHTML = `
    <form class="sf-sheet sf-form">
      <p class="sf-title">New client</p>
      <label for="sfName">Who is it? (optional)</label>
      <input id="sfName" type="text" placeholder="Couple with dog" autocomplete="off">
      <label for="sfCode">Your own code (empty = automatic)</label>
      <input id="sfCode" type="text" placeholder="Automatic" maxlength="20"
        autocomplete="off" autocapitalize="characters" spellcheck="false">
      <p class="sf-hint">At least 6 characters. Avoid easy codes like 123456: anyone who guesses one can see the previews.</p>
      <p class="sf-error" aria-live="polite"></p>
      <button type="submit" class="button button-primary">Create</button>
      <button type="button" class="button button-secondary" data-sf="cancel">Cancel</button>
    </form>`;
  document.body.appendChild(overlay);

  const form = $("form", overlay);
  const submit = $("button[type='submit']", form);
  $("[data-sf='cancel']", form).addEventListener("click", () => overlay.remove());

  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (submit.disabled) return;
    $(".sf-error", form).textContent = "";
    setButtonLoading(submit, true, "Creating...");

    try {
      const when = new Date().toLocaleString("en-GB", {
        day: "numeric", month: "short", hour: "2-digit", minute: "2-digit"
      });
      const created = await insertGallery({
        title: `${$("#sfName", form).value.trim() || "Client"} - ${when}`,
        location: "",
        expires_at: null
      }, readOwnCode($("#sfCode", form).value));

      overlay.remove();
      state.adminGalleries.unshift(created);
      showClientCard(created);
      await loadAdminGalleries();
      await loadUploadGalleryOptions();

    } catch (error) {
      console.error("New client:", error);
      $(".sf-error", form).textContent = error.message;
      setButtonLoading(submit, false);
    }
  });
}

function filterGalleries() {
  const query = ($("#sfSearch")?.value || "").trim().toLowerCase();
  $$("#adminGalleryList .admin-gallery-card").forEach(card => {
    card.style.display = !query || card.dataset.search.includes(query) ? "" : "none";
  });
}

function setupQuickClient() {
  const style = document.createElement("style");
  style.textContent = `
    .sf-new-client { display:block; width:100%; margin:0 0 24px; padding:22px; font-size:1.25rem; }
    .sf-card-actions { display:flex; flex-wrap:wrap; gap:8px; }
    .sf-overlay { position:fixed; inset:0; z-index:9000; background:var(--bg);
      overflow-y:auto; -webkit-overflow-scrolling:touch; padding:20px; }
    .sf-sheet { max-width:420px; margin:0 auto; display:flex; flex-direction:column;
      gap:10px; text-align:center; }
    .sf-title { font-family:var(--font-heading); font-size:1.5rem; margin:0; }
    .sf-hint { color:var(--muted); margin:0; }
    .sf-qr { width:min(100%, 46vh); aspect-ratio:1; margin:0 auto; background:#fff;
      border-radius:var(--radius); display:flex; align-items:center; justify-content:center; }
    .sf-qr svg { width:100%; height:100%; }
    .sf-code { font-size:2.2rem; font-weight:700; letter-spacing:0.18em; margin:0;
      user-select:all; -webkit-user-select:all; }
    .sf-form { text-align:left; padding-top:24px; }
    .sf-form .sf-title { text-align:center; }
    .sf-form input, #sfSearch { width:100%; box-sizing:border-box; padding:16px; font:inherit;
      font-size:1.1rem; border:1px solid var(--border); border-radius:12px; background:#fff; }
    .sf-error { color:#a32020; margin:0; font-weight:700; }
    #sfSearch { margin:0 0 16px; }
    #adminGalleryList .admin-gallery-card { background:#fff; border:1px solid var(--border);
      border-radius:14px; padding:18px; margin:0 0 14px; }
    #adminGalleryList h3 { margin:0 0 4px; }
    .sf-big-code { font-size:1.5rem; font-weight:700; letter-spacing:0.12em; margin:4px 0; }
    .sf-photos { display:inline-block; padding:4px 12px; border-radius:999px; background:#e5f1e5;
      color:#1f5c2a; font-weight:700; }
    .sf-photos.is-empty { background:#fbecd2; color:#7a4a00; }
    .sf-filters { display:flex; gap:8px; margin:0 0 16px; }
    .sf-filters button { flex:1; min-height:52px; border-radius:999px; border:1px solid var(--border);
      background:#fff; font:700 1rem var(--font-body, inherit); color:var(--text); cursor:pointer; }
    .sf-filters button.active { background:var(--text); color:#fff; }
    .sf-order { background:#fff; border:1px solid var(--border); border-left:8px solid #d99000;
      border-radius:14px; padding:18px; margin:0 0 14px; }
    .sf-order.is-paid { border-left-color:#2f8f46; }
    .sf-order p { margin:4px 0; overflow-wrap:anywhere; }
    .sf-order-top { display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap; }
    .sf-amount { font-size:2rem; font-weight:700; }
    .sf-badge { padding:6px 14px; border-radius:999px; font-weight:700; background:#fbecd2; color:#7a4a00; }
    .is-paid .sf-badge { background:#e5f1e5; color:#1f5c2a; }
    .sf-gallery { font-size:1.15rem; font-weight:700; }
    .sf-line { color:var(--muted); }
    .sf-note { background:var(--bg); border-radius:8px; padding:8px 12px; }
    .sf-order details { margin:8px 0; }
    .sf-order .button { width:100%; margin-top:8px; }
  `;
  document.head.appendChild(style);

  const panel = $("#adminTabGalleries");
  if (!panel) return;
  const button = document.createElement("button");
  button.type = "button";
  button.id = "sfNewClient";
  button.className = "button button-primary sf-new-client";
  button.textContent = "+ New client";
  button.addEventListener("click", () => createQuickClient(button));
  panel.prepend(button);

  const list = $("#adminGalleryList");
  if (list) {
    const search = document.createElement("input");
    search.id = "sfSearch";
    search.type = "search";
    search.placeholder = "Search by name or code";
    search.addEventListener("input", filterGalleries);
    list.before(search);
  }

  const location = $("#sessionLocation");
  if (location) {
    const label = document.createElement("label");
    label.htmlFor = "sessionOwnCode";
    label.textContent = "Your own code (empty = automatic)";
    const input = document.createElement("input");
    input.id = "sessionOwnCode";
    input.type = "text";
    input.maxLength = 20;
    input.autocomplete = "off";
    input.placeholder = "Automatic";
    location.after(label, input);
  }
}

/* -------------------- LANGUAGE (ENGLISH / SPANISH) -------------------- */

const ES = {
  "HOW IT WORKS": "CÓMO FUNCIONA",
  "Easy as a smile 📸": "Tan fácil como sonreír 📸",
  "Type your code": "Escribe tu código",
  "Type your code or scan your QR. Your moments are waiting!": "Escribe tu código o escanea tu QR. ¡Tus momentos te esperan!",
  "Tap what you love": "Toca lo que te enamora",
  "That smile, that hug, that look. Pick the photos that make you feel it all again.": "Esa sonrisa, ese abrazo, esa mirada. Elige las fotos que te hagan sentirlo otra vez.",
  "Add your email and pay on SumUp's secure page. Your card details never touch our site.": "Añade tu correo y paga en la página segura de SumUp. Los datos de tu tarjeta nunca pasan por nuestra web.",
  "Get your originals": "Recibe tus originales",
  "Your original photos land in your inbox within 3 hours of payment, with no watermark.": "Tus fotos originales llegan a tu correo en un máximo de 3 horas tras el pago, sin marca de agua.",
  "No photos selected": "Ninguna foto elegida",
  "Tap the photos you love.": "Toca las fotos que te gusten.",
  "2 more for just €5": "2 fotos más por solo €5",
  "Pick 1 more — 3 photos for €10": "Elige 1 más: 3 fotos por €10",
  "7 more for €15": "7 fotos más por €15",
  "Buy 3 for €10": "Comprar 3 por €10",
  "Buy this photo · €5": "Comprar esta foto · €5",
  "Instagram": "Instagram",
  "10 photos is the most you can pick one by one. Choose all photos instead.": "Puedes elegir hasta 10 fotos una a una. Para más, elige todas.",
  "Just tap the photos you love. The price follows.": "Toca las fotos que te gusten. El precio se calcula solo.",
  "Your first 3 photos are selected.": "Quedan elegidas tus 3 primeras fotos.",
  "Choose 1, 3 or 10 photos, or all of them.": "Elige 1, 3 o 10 fotos, o todas.",
  "🔒 Originals without watermark, by email, within 3 hours of payment.": "🔒 Originales sin marca de agua, por correo, en un máximo de 3 horas tras el pago.",
  "STREETFRAME — Your Moment. Your Photograph.": "STREETFRAME — Tu momento. Tu fotografía.",
  "Home": "Inicio",
  "How it works": "Cómo funciona",
  "Find my photos": "Ver mis fotos",
  "Photographer": "Fotógrafo",
  "Open navigation": "Abrir menú",
  "Main navigation": "Menú principal",
  "STREETFRAME Home": "Inicio de STREETFRAME",
  "YOUR MOMENT. YOUR PHOTOGRAPH.": "TU MOMENTO. TU FOTOGRAFÍA.",
  "A moment worth": "Un momento que merece",
  "remembering.": "ser recordado.",
  "We capture spontaneous moments on the streets. Find your photographs, choose your favourites and keep your memories forever.": "Capturamos momentos espontáneos en la calle. Encuentra tus fotografías, elige tus favoritas y guarda tus recuerdos para siempre.",
  "Your photographs. Your choice. Your memories.": "Tus fotos. Tu elección. Tus recuerdos.",
  "Contact us on Instagram: @rd__photography.01": "Contáctanos en Instagram: @rd__photography.01",
  "Street portrait under a stone arch": "Retrato callejero bajo un arco de piedra",
  "REAL MOMENTS. REAL PEOPLE.": "MOMENTOS REALES. PERSONAS REALES.",
  "SIMPLE AND EASY": "SENCILLO Y RÁPIDO",
  "Your photographs are just a few steps away.": "Tus fotografías están a solo unos pasos.",
  "Enter your code": "Introduce tu código",
  "Type the private gallery code your photographer gave you. Your moments are waiting.": "Escribe el código privado que te dio tu fotógrafo. Tus momentos te esperan.",
  "View your photos": "Mira tus fotos",
  "Browse your personal gallery and tap any photograph to admire it full screen.": "Recorre tu galería personal y toca cualquier foto para verla a pantalla completa.",
  "Choose your package": "Elige tu paquete",
  "photo": "foto",
  "photos": "fotos",
  "All": "Todas",
  "One, three, ten or the full session: pick what suits you best.": "Una, tres, diez o la sesión completa: elige lo que prefieras.",
  "Select your favourites": "Marca tus favoritas",
  "Mark the photographs you love. A clear counter keeps you on track.": "Marca las fotos que te encantan. Un contador claro te guía.",
  "Pay securely": "Paga con seguridad",
  "Add your email address and complete your payment with SumUp.": "Añade tu correo y completa el pago con SumUp.",
  "Receive them by email": "Recíbelas por correo",
  "Once your payment is confirmed, your original photographs arrive by email, without watermark.": "Cuando se confirme el pago, tus fotos originales llegarán por correo, sin marca de agua.",
  "KEEP YOUR FAVOURITES": "QUÉDATE CON TUS FAVORITAS",
  "Choose your memories": "Elige tus recuerdos",
  "Select your photographs and choose the package that works best for you.": "Selecciona tus fotos y elige el paquete que más te convenga.",
  "Single": "Individual",
  "1 photograph": "1 fotografía",
  "Small set": "Pack pequeño",
  "3 photographs": "3 fotografías",
  "Collection": "Colección",
  "10 photographs": "10 fotografías",
  "Full session": "Sesión completa",
  "All photographs": "Todas las fotografías",
  "YOUR PHOTOGRAPHS ARE WAITING": "TUS FOTOGRAFÍAS TE ESPERAN",
  "Let's find your moment.": "Encontremos tu momento.",
  "YOUR PRIVATE GALLERY": "TU GALERÍA PRIVADA",
  "Find your photos": "Encuentra tus fotos",
  "Enter the unique code provided by your photographer to access your photographs.": "Introduce el código único que te dio tu fotógrafo para ver tus fotografías.",
  "Gallery code": "Código de galería",
  "Enter your gallery code": "Introduce tu código",
  "Find gallery": "Buscar galería",
  "YOUR PHOTOGRAPHS": "TUS FOTOGRAFÍAS",
  "Your gallery": "Tu galería",
  "Your Gallery": "Tu galería",
  "STEP 1": "PASO 1",
  "STEP 2": "PASO 2",
  "Select your photos": "Selecciona tus fotos",
  "Choose a package first.": "Primero elige un paquete.",
  "Clear selection": "Borrar selección",
  "No package selected": "Ningún paquete elegido",
  "Choose a package to start": "Elige un paquete para empezar",
  "Continue": "Continuar",
  "Complete your order": "Completa tu pedido",
  "Email address (required)": "Correo electrónico (obligatorio)",
  "✉ Your photos will be sent to this email address. Please check it carefully.": "✉ Enviaremos tus fotos a este correo. Revísalo bien.",
  "you@example.com": "tu@ejemplo.com",
  "Pay with SumUp": "Pagar con SumUp",
  "Opening SumUp...": "Abriendo SumUp...",
  "Your original photographs are emailed to you after your payment is confirmed.": "Te enviamos las fotos originales por correo cuando se confirme el pago.",
  "YOUR PURCHASE": "TU COMPRA",
  "Your photographs": "Tus fotografías",
  "After your payment has been confirmed, your purchased photographs will appear here.": "Cuando se confirme el pago, tus fotos compradas aparecerán aquí.",
  "Access my downloads": "Ver mis descargas",
  "INFORMATION": "INFORMACIÓN",
  "Terms and conditions": "Términos y condiciones",
  "STREETFRAME provides private photography galleries where customers can view and purchase photographs.": "STREETFRAME ofrece galerías privadas de fotografía donde los clientes pueden ver y comprar fotos.",
  "Orders and payments": "Pedidos y pagos",
  "Customers select a package and complete payment using the payment link provided during checkout. Orders are processed after payment verification.": "El cliente elige un paquete y paga con el enlace que aparece al finalizar. Los pedidos se procesan tras verificar el pago.",
  "Digital photographs": "Fotografías digitales",
  "Purchased original photographs are made available for digital download after the order is confirmed.": "Las fotos originales compradas se pueden descargar cuando se confirma el pedido.",
  "Contact": "Contacto",
  "For questions about an order or your photographs, contact the STREETFRAME team.": "Si tienes dudas sobre un pedido o tus fotos, contacta con el equipo de STREETFRAME.",
  "← Back to home": "← Volver al inicio",
  "YOUR INFORMATION": "TUS DATOS",
  "Privacy policy": "Política de privacidad",
  "STREETFRAME uses the information necessary to operate private photography galleries, process orders and deliver purchased photographs.": "STREETFRAME usa la información necesaria para gestionar galerías privadas, procesar pedidos y entregar las fotos compradas.",
  "Information we may process": "Datos que podemos tratar",
  "This may include gallery codes, selected photographs, order details and an email address when provided.": "Pueden incluir códigos de galería, fotos seleccionadas, datos del pedido y tu correo si lo facilitas.",
  "Photograph storage": "Almacenamiento de las fotos",
  "Original photographs and preview photographs are stored in private storage. Access is controlled by the gallery and order workflow.": "Las fotos originales y las vistas previas se guardan en un almacenamiento privado. El acceso se controla mediante la galería y el pedido.",
  "Payments": "Pagos",
  "Payments are handled through the payment provider. STREETFRAME does not ask customers to send card details through this website.": "Los pagos los gestiona el proveedor de pagos. STREETFRAME no pide datos de tarjeta en esta web.",
  "For privacy-related questions, contact the STREETFRAME team.": "Para dudas sobre privacidad, contacta con el equipo de STREETFRAME.",
  "Real moments. Beautiful memories.": "Momentos reales. Recuerdos bonitos.",
  "Terms": "Términos",
  "Privacy": "Privacidad",
  "All rights reserved.": "Todos los derechos reservados.",
  "STREETFRAME. All rights reserved.": "STREETFRAME. Todos los derechos reservados.",
  "Photo preview": "Vista de la foto",
  "Close": "Cerrar",
  "Previous photo": "Foto anterior",
  "Next photo": "Foto siguiente",
  "Select this photo": "Elegir esta foto",
  "✓ Selected": "✓ Elegida",
  "Select": "Elegir",
  "⤢ View": "⤢ Ver",
  "View photo full screen": "Ver la foto a pantalla completa",
  "Street photo": "Foto callejera",
  "Preview unavailable": "Vista previa no disponible",
  "Finding your photos...": "Buscando tus fotos...",
  "Enter your gallery code.": "Introduce tu código.",
  "Your photos are not here yet. Please open your link again a little later.": "Tus fotos aún no están. Vuelve a abrir tu enlace un poco más tarde.",
  "Could not load this gallery.": "No se pudo cargar la galería.",
  "Gallery not found.": "Galería no encontrada.",
  "Full session already includes every photo.": "La sesión completa ya incluye todas las fotos.",
  "Every photo in this gallery is included.": "Incluye todas las fotos de esta galería.",
  "Not enough photos in this gallery": "No hay suficientes fotos en esta galería",
  "Please choose a package.": "Elige un paquete.",
  "There are no photos available to purchase.": "No hay fotos disponibles para comprar.",
  "Your selection contains an invalid photo.": "Tu selección contiene una foto no válida.",
  "Open a gallery first.": "Primero abre una galería.",
  "Enter a valid email address. Your photos are sent there.": "Introduce un correo válido. Allí te enviaremos las fotos.",
  "Preparing payment...": "Preparando el pago...",
  "Please wait...": "Espera...",
  "Could not create your order.": "No se pudo crear tu pedido.",
  "Order reference": "Referencia del pedido",
  "Paste your order reference": "Pega la referencia de tu pedido",
  "Enter your order reference.": "Introduce la referencia de tu pedido.",
  "Waiting for payment confirmation. Keep this page open, or come back later with the same link.": "Esperando la confirmación del pago. Deja esta página abierta o vuelve más tarde con el mismo enlace.",
  "Download photo": "Descargar foto",
  "Gallery code is required.": "Falta el código de galería.",
  "Gallery not found or not published.": "Galería no encontrada o no publicada.",
  "This gallery has expired.": "Esta galería ha caducado.",
  "Unexpected server error.": "Error inesperado del servidor. Inténtalo de nuevo.",
  "Invalid package.": "Paquete no válido.",
  "Select the photographs you want to purchase.": "Selecciona las fotos que quieres comprar.",
  "This package is not available.": "Este paquete no está disponible.",
  "One or more selected photos do not belong to this gallery.": "Alguna foto elegida no pertenece a esta galería.",
  "An original photo is not available. Please contact the photographer.": "Falta una foto original. Contacta con el fotógrafo.",
  "The payment page could not be opened. Please try again.": "No se pudo abrir la página de pago. Inténtalo de nuevo.",
  "Order not found.": "Pedido no encontrado.",
  "No purchased photographs were found for this order.": "No se encontraron fotos compradas en este pedido.",
  "Some purchased originals are unavailable. Contact the photographer.": "Faltan algunas fotos compradas. Contacta con el fotógrafo.",
  "Connection problem. Please try again.": "Problema de conexión. Inténtalo de nuevo."
};

// Texts that contain numbers, emails or references.
const ES_PATTERNS = [
  [/^(\d+) \/ (\d+) · (\d+) selected$/, "$1 / $2 · $3 elegidas"],
  [/^Pick (\d+) more: 10 photos, €2\.50 each$/, "Elige $1 más: 10 fotos, €2.50 cada una"],
  [/^All (\d+) photos for €25 more$/, "Las $1 fotos por €25 más"],
  [/^All (\d+) photos · €50$/, "Las $1 fotos · €50"],
  [/^All (\d+) photos · €50 · €([\d.]+) each$/, "Las $1 fotos · €50 · €$2 cada una"],
  [/^Buy · (€\d+)$/, "Comprar · $1"],
  [/^Found (\d+) photos\.$/, "Encontramos $1 fotos."],
  [/^(\d+) photos$/, "$1 fotos"],
  [/^(\d+) selected$/, "$1 elegidas"],
  [/^All (\d+) photos included$/, "Las $1 fotos incluidas"],
  [/^(\d+) of (\d+) selected( ✓)?$/, "$1 de $2 elegidas$3"],
  [/^(\d+) \/ (\d+) · (\d+) of (\d+) selected$/, "$1 / $2 · $3 de $4 elegidas"],
  [/^Tap exactly (\d+) photo\(s\)\.$/, "Toca exactamente $1 foto(s)."],
  [/^This package includes (\d+) photos\. Tap a selected photo to remove it\.$/, "Este paquete incluye $1 fotos. Toca una foto elegida para quitarla."],
  [/^1 Photo · (€\d+)$/, "1 foto · $1"],
  [/^(\d+) Photos · (€\d+)$/, "$1 fotos · $2"],
  [/^Full Session · (€\d+)$/, "Sesión completa · $1"],
  [/^Please select exactly (\d+) photo\(s\) for this package\.$/, "Elige exactamente $1 foto(s) para este paquete."],
  [/^This package requires exactly (\d+) selected photo\(s\)\.$/, "Este paquete necesita exactamente $1 foto(s)."],
  [/^Order created\. Complete the payment\. After confirmation your photos are sent to (.+)\.$/, "Pedido creado. Completa el pago. Cuando se confirme, enviaremos tus fotos a $1."],
  [/^Keep this order reference: (\S+)\. After payment is confirmed, return here and select Access my downloads\.$/, "Guarda esta referencia: $1. Cuando se confirme el pago, vuelve aquí y pulsa Ver mis descargas."],
  [/^Payment confirmed\. (\d+) original photo\(s\) are ready\.$/, "Pago confirmado. Tus $1 foto(s) originales están listas."]
];

const NOT_TRANSLATED =
  "#view-admin-dashboard, #view-photographer-login, .sf-overlay, .brand, #sfLang, script, style";
const TRANSLATED_ATTRIBUTES = ["placeholder", "title", "aria-label", "alt"];
const EN_FROM_ES = new Map(Object.entries(ES).map(([english, spanish]) => [spanish, english]));
const textMemory = new WeakMap();
const attributeMemory = new WeakMap();

let language = "en";
try {
  const fromLink = new URLSearchParams(window.location.search).get("lang");
  const stored = fromLink || localStorage.getItem("sf_lang");
  if (stored === "es") language = "es";
} catch (error) {
  console.warn("Could not read the language choice:", error);
}

// Server errors arrive as "service returned HTTP 400: message"; customers only need the message.
function cleanError(text) {
  const server = text.match(/^[\w-]+ returned HTTP \d+: (.*)$/);
  if (server) return server[1];
  if (/^Cloudflare could not reach/.test(text)) return "Connection problem. Please try again.";
  return text;
}

function toSpanish(english) {
  if (Object.prototype.hasOwnProperty.call(ES, english)) return ES[english];
  for (const [pattern, replacement] of ES_PATTERNS) {
    if (pattern.test(english)) return english.replace(pattern, replacement);
  }
  return english;
}

function localize(value, memory) {
  const parts = value.match(/^(\s*)([\s\S]*?)(\s*)$/);
  const core = parts[2].replace(/\s+/g, " ");
  if (!core) return { english: value, shown: value };

  const english = memory && memory.shown === value
    ? memory.english
    : (() => {
        const source = cleanError(EN_FROM_ES.get(core) || core);
        return source === core ? value : parts[1] + source + parts[3];
      })();

  const englishCore = english.trim().replace(/\s+/g, " ");
  const spanish = language === "es" ? toSpanish(englishCore) : englishCore;
  const shown = spanish === englishCore ? english : parts[1] + spanish + parts[3];
  return { english, shown };
}

function translateNode(node) {
  const parent = node.parentElement;
  if (!parent || parent.closest(NOT_TRANSLATED)) return;
  const result = localize(node.nodeValue, textMemory.get(node));
  textMemory.set(node, result);
  if (node.nodeValue !== result.shown) node.nodeValue = result.shown;
}

function translateAttributes(element) {
  if (element.closest(NOT_TRANSLATED) && !element.classList.contains("brand")) return;
  const memory = attributeMemory.get(element) || {};
  TRANSLATED_ATTRIBUTES.forEach(name => {
    const value = element.getAttribute(name);
    if (!value) return;
    const result = localize(value, memory[name]);
    memory[name] = result;
    if (value !== result.shown) element.setAttribute(name, result.shown);
  });
  attributeMemory.set(element, memory);
}

function translateTree(root) {
  if (root.nodeType === Node.TEXT_NODE) {
    translateNode(root);
    return;
  }
  if (root.nodeType !== Node.ELEMENT_NODE) return;
  translateAttributes(root);
  root.querySelectorAll("*").forEach(translateAttributes);
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  nodes.forEach(translateNode);
}

let pageTitle = "";

function applyLanguage(next) {
  language = next;
  try {
    localStorage.setItem("sf_lang", next);
  } catch (error) {
    console.warn("Could not save the language choice:", error);
  }
  document.documentElement.lang = next;
  document.title = next === "es" ? toSpanish(pageTitle) : pageTitle;
  $$("#sfLang button").forEach(button => {
    const active = button.dataset.lang === next;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
  });
  translateTree(document.body);
}

function setupLanguage() {
  const style = document.createElement("style");
  style.textContent = `
    #sfLang { display:flex; margin-left:auto; border:1px solid var(--border); border-radius:999px;
      overflow:hidden; flex:none; background:#fff; }
    #sfLang button { border:0; background:transparent; min-width:40px; min-height:40px;
      font:700 0.8rem var(--font-body, inherit); color:var(--muted); cursor:pointer; }
    #sfLang button.active { background:var(--text); color:#fff; }
    @media (max-width:1000px) { .header-inner { gap:12px; } .main-nav { gap:14px; } }
    @media (max-width:900px) and (min-width:721px) { .header-cta { display:none; } }
  `;
  document.head.appendChild(style);

  const header = $(".header-inner");
  if (header) {
    const picker = document.createElement("div");
    picker.id = "sfLang";
    picker.setAttribute("role", "group");
    picker.setAttribute("aria-label", "Language / Idioma");
    picker.innerHTML =
      '<button type="button" data-lang="en" title="English">EN</button>' +
      '<button type="button" data-lang="es" title="Español">ES</button>';
    header.insertBefore(picker, $("#mobileMenuToggle"));
    $$("button", picker).forEach(button => {
      button.addEventListener("click", () => applyLanguage(button.dataset.lang));
    });
  }

  pageTitle = document.title;
  applyLanguage(language);

  new MutationObserver(changes => {
    changes.forEach(change => {
      if (change.type === "childList") change.addedNodes.forEach(translateTree);
      else if (change.type === "characterData") translateNode(change.target);
      else translateAttributes(change.target);
    });
  }).observe(document.body, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: TRANSLATED_ATTRIBUTES
  });
}

/* -------------------- APP INITIALIZATION -------------------- */

async function initializeStreetframe() {
  const year = $("#current-year");
  if (year) year.textContent = new Date().getFullYear();

  setupNavigation();
  setupEventListeners();
  restoreCustomerOrderReference();

  setupQuickClient();
  setupHowItWorks();
  setupEasyBuying();
  setupLanguage();
  openOrderFromLink();
  openGalleryFromLink();
  await restoreAuthentication();

  console.log("STREETFRAME initialized.");
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initializeStreetframe);
} else {
  initializeStreetframe();
}

/* -------------------- AUTH STATE CHANGES -------------------- */

supabaseClient.auth.onAuthStateChange(async (event, session) => {
  if (event === "SIGNED_OUT") {
    state.user = null;
    state.isAdmin = false;
    return;
  }

  if (session?.user) {
    state.user = session.user;
  }
});
