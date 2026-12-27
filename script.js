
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
  "5": "https://pay.sumup.com/p/s/XQDK4B43NL",
  "10": "https://pay.sumup.com/p/s/XIM7P1RMZY",
  "25": "https://pay.sumup.com/p/s/XCWQKMZDSM",
  "50": "https://pay.sumup.com/p/s/XCDOVE2COW"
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
    let created = null;
    let lastError = null;

    for (let attempt = 0; attempt < 5; attempt++) {
      const code = makeSessionCode();

      const { data, error } = await supabaseClient
        .from("sessions")
        .insert({
          photographer_id: state.user.id,
          session_code: code,
          title,
          location,
          status: "published",
          photo_count: 0,
          expires_at: $("#sessionExpiry")?.value
            ? new Date(`${$("#sessionExpiry").value}T23:59:59`).toISOString()
            : null
        })
        .select()
        .single();

      if (!error) {
        created = data;
        break;
      }

      lastError = error;
      if (!String(error.message).toLowerCase().includes("duplicate")) {
        throw error;
      }
    }

    if (!created) throw lastError || new Error("Could not create gallery.");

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
    <article class="admin-gallery-card">
      <div>
        <h3>${escapeHTML(gallery.title)}</h3>
        <p>Code: <strong>${escapeHTML(gallery.session_code)}</strong></p>
        <p>Location: ${escapeHTML(gallery.location || "—")}</p>
        <p>Status: ${escapeHTML(gallery.status)}</p>
        <p>Photos: ${Number(gallery.photo_count || 0)}</p>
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

function togglePhotoSelection(photoId) {
  const packageInfo = PACKAGES[state.selectedPackage];

  if (!packageInfo) {
    showToast("Choose a package first.");
    $(".package-step")?.scrollIntoView({ behavior: "smooth", block: "start" });
    return;
  }

  if (packageInfo.photos === null) {
    showToast("Full session already includes every photo.");
    return;
  }

  if (state.selectedPhotoIds.has(photoId)) {
    state.selectedPhotoIds.delete(photoId);
  } else if (packageInfo.photos === 1) {
    state.selectedPhotoIds.clear();
    state.selectedPhotoIds.add(photoId);
  } else if (state.selectedPhotoIds.size >= packageInfo.photos) {
    showToast(`This package includes ${packageInfo.photos} photos. Tap a selected photo to remove it.`);
    return;
  } else {
    state.selectedPhotoIds.add(photoId);
  }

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

  const packageInfo = PACKAGES[state.selectedPackage];
  const chosen = packageInfo?.photos ? ` · ${state.selectedPhotoIds.size} of ${packageInfo.photos} selected` : "";
  $("#lightboxCounter").textContent = `${lightboxIndex + 1} / ${state.galleryPhotos.length}${chosen}`;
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
    if (!state.selectedPackage) {
      closeLightbox();
    }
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

function updateSelectionSummary() {
  const packageInfo = PACKAGES[state.selectedPackage];
  const count = state.selectedPhotoIds.size;
  const title = $("#selectionBarTitle");
  const status = $("#selectionBarStatus");
  const hint = $("#selectionHint");
  let ready = false;
  let text = "Choose a package to start";
  let help = "Choose a package first.";

  if (packageInfo?.photos === null) {
    ready = count > 0;
    text = `All ${count} photos included`;
    help = "Every photo in this gallery is included.";
  } else if (packageInfo) {
    ready = count === packageInfo.photos;
    text = `${count} of ${packageInfo.photos} selected${ready ? " ✓" : ""}`;
    help = `Tap exactly ${packageInfo.photos} photo(s).`;
  }

  if (title) title.textContent = packageInfo ? `${packageInfo.label} · €${packageInfo.price}` : "No package selected";
  if (status) status.textContent = text;
  if (hint) hint.textContent = help;

  const barButton = $("#selectionBarButton");
  if (barButton) barButton.disabled = !ready;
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

  const previous = PACKAGES[state.selectedPackage];
  state.selectedPackage = packageKey;
  const limit = PACKAGES[packageKey].photos;

  if (limit === null) {
    state.selectedPhotoIds = new Set(state.galleryPhotos.map(photo => String(photo.id)));
  } else if (previous && previous.photos === null) {
    state.selectedPhotoIds.clear();
  } else {
    state.selectedPhotoIds = new Set(Array.from(state.selectedPhotoIds).slice(0, limit));
  }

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

  const button = $("#createCustomerOrder");
  if (button) {
    button.disabled = !state.selectedPackage;
  }
}

function validatePackageSelection() {
  const key = state.selectedPackage;
  const packageInfo = PACKAGES[key];

  if (!packageInfo) {
    throw new Error("Please choose a package.");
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

/* -------------------- CUSTOMER ORDER / SUMUP -------------------- */

async function createCustomerOrder() {
  const button = $("#createCustomerOrder");
  const message = $("#checkoutMessage");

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
      customerEmail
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

    showMessage(
      message,
      `Order created. Complete the payment. After confirmation your photos are sent to ${customerEmail}.`,
      "success"
    );

    if (result.automatic) {
      window.location.assign(paymentUrl);
      return;
    }

    // Manual verification: keep this page open so the photos can appear here.
    setButtonLoading(button, false);
    showPaymentLink(paymentUrl);
    watchOrder(result.orderId);

  } catch (error) {
    console.error("Create order:", error);
    showMessage(message, error.message || "Could not create your order.", "error");
    setButtonLoading(button, false);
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

function showPaymentLink(url) {
  const message = $("#checkoutMessage");
  if (!message) return;
  const link = document.createElement("a");
  link.href = url;
  link.target = "_blank";
  link.rel = "noopener";
  link.className = "button button-primary button-full";
  link.textContent = "Pay now with SumUp";
  message.append(document.createElement("br"), link);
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

async function loadAdminOrders() {
  const container = $("#adminOrdersList");
  if (!container || !state.isAdmin) return;

  container.innerHTML = "<p>Loading orders...</p>";

  try {
    const result = await callAdminFunction("admin-list-orders");
    state.adminOrders = result.orders || [];

    if (!state.adminOrders.length) {
      container.innerHTML = "<p>No customer orders yet.</p>";
      return;
    }

    container.innerHTML = state.adminOrders.map(order => {
      const paid = order.payment_status === "paid";
      const items = order.items || order.order_items || [];

      return `
        <article class="admin-order-card">
          <h3>Order ${escapeHTML(order.id)}</h3>
          <p>Gallery: ${escapeHTML(order.sessions?.title || "—")} (${escapeHTML(order.sessions?.session_code || "—")})</p>
          <p>Package: ${escapeHTML(items[0]?.package_type || "—")}</p>
          <p>Photos: ${escapeHTML(items.map(item => item.photos?.file_name).filter(Boolean).join(", ") || "—")}</p>
          <p>Customer: ${escapeHTML(order.customer_email || "Not provided")}</p>
          <p>Total: €${(Number(order.total_cents || 0) / 100).toFixed(2)}</p>
          <p>Payment: <strong>${escapeHTML(order.payment_status || "pending")}</strong></p>
          <p>Fulfillment: ${escapeHTML(order.fulfillment_status || "pending")}</p>
          <p>Created: ${escapeHTML(formatDate(order.created_at))}</p>
          <p>Items: ${items.length}</p>
          ${paid
            ? `<span class="order-paid-label">Payment confirmed</span>
               <button type="button" data-confirm-order="${escapeHTML(order.id)}" data-resend="1">
                 Send email again
               </button>`
            : `<button type="button" data-confirm-order="${escapeHTML(order.id)}">
                 Confirm SumUp payment
               </button>`}
        </article>
      `;
    }).join("");

    $$("[data-confirm-order]", container).forEach(button => {
      button.addEventListener("click", () => {
        if (button.dataset.resend) resendPhotos(button.dataset.confirmOrder, button);
        else confirmAdminOrder(button.dataset.confirmOrder, button);
      });
    });

  } catch (error) {
    console.error("Admin orders:", error);
    container.innerHTML = `<p class="error">${escapeHTML(error.message)}</p>`;
  }
}

async function confirmAdminOrder(orderId, button) {
  const confirmed = window.confirm(
    "Have you personally checked SumUp and confirmed that this exact order has been paid?"
  );

  if (!confirmed) return;

  const providerReference = window.prompt(
    "Enter the SumUp transaction reference (recommended):",
    ""
  ) || "";

  const verificationNote = window.prompt(
    "Optional verification note:",
    "Manually verified in SumUp"
  ) || "";

  setButtonLoading(button, true, "Confirming...");

  try {
    const result = await callAdminFunction("admin-confirm-order", {
      orderId,
      providerReference,
      verificationNote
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

  $("#createCustomerOrder")?.addEventListener("click", createCustomerOrder);
  $("#selectionBarButton")?.addEventListener("click", () => {
    $("#checkoutPanel")?.scrollIntoView({ behavior: "smooth", block: "center" });
  });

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

async function createQuickClient(button) {
  if (!state.isAdmin || !state.user) {
    showToast("Please log in as administrator.");
    return;
  }

  const note = window.prompt(
    "Who is this? (optional, e.g. couple with dog)",
    ""
  );
  if (note === null) return;

  setButtonLoading(button, true, "Creating...");

  try {
    const when = new Date().toLocaleString("en-GB", {
      day: "numeric", month: "short", hour: "2-digit", minute: "2-digit"
    });
    const title = `${note.trim() || "Client"} - ${when}`;
    let created = null;
    let lastError = null;

    for (let attempt = 0; attempt < 5 && !created; attempt++) {
      const { data, error } = await supabaseClient
        .from("sessions")
        .insert({
          photographer_id: state.user.id,
          session_code: makeSessionCode(),
          title,
          location: "",
          status: "published",
          photo_count: 0,
          expires_at: null
        })
        .select()
        .single();

      if (!error) {
        created = data;
      } else {
        lastError = error;
        if (!String(error.message).toLowerCase().includes("duplicate")) break;
      }
    }

    if (!created) throw lastError || new Error("Could not create the client.");

    state.adminGalleries.unshift(created);
    showClientCard(created);
    await loadAdminGalleries();
    await loadUploadGalleryOptions();

  } catch (error) {
    console.error("New client:", error);
    alert("Could not create the client: " + error.message);
  } finally {
    setButtonLoading(button, false);
  }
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
}

/* -------------------- APP INITIALIZATION -------------------- */

async function initializeStreetframe() {
  const year = $("#current-year");
  if (year) year.textContent = new Date().getFullYear();

  setupNavigation();
  setupEventListeners();
  restoreCustomerOrderReference();

  setupQuickClient();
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
