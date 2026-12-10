(function () {
  "use strict";

  const STORAGE_EDITS_KEY = "medivault_stock_edits_v5";
  const STORAGE_BASE_URL_KEY = "medivault_qr_base_url_v1";
  const LIVE_PRODUCTION_URL = "https://medicine-puce-ten.vercel.app";

  const DEFAULT_PAGE_LIMITS = {
    cards: 36,
    grouped: 30,
    table: 60,
    labels: 40
  };

  const state = {
    items: [],
    filteredItems: [],
    vendorInvoices: [],
    filteredVendorInvoices: [],
    view: "cards",
    vendorSubView: "grouped",
    tablePreset: "overview",
    search: "",
    subCategory: "all",
    vendorId: "all",
    sort: "default",
    pageLimits: { ...DEFAULT_PAGE_LIMITS },
    customBaseUrl: localStorage.getItem(STORAGE_BASE_URL_KEY) || "",
    detectedLanUrl: "",
    useLanInLocal: false,
    activeItemUid: null,
    activeVendorName: null,
    scannerStream: null,
    scannerRafId: null
  };

  // ---------- Utilities ----------

  function escapeHtml(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function formatCurrency(num) {
    const val = Number(num) || 0;
    return "₹" + val.toLocaleString("en-IN", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    });
  }

  function normalizeSubCategory(val) {
    const raw = String(val || "").trim().toUpperCase();
    if (!raw) return "OTHER";
    if (raw === "MEDCINE" || raw === "MEDICINE") return "MEDICINE";
    if (raw === "CUNSUMABLES" || raw === "CONSUMABLES") return "CONSUMABLES";
    return raw;
  }

  function parseDdMmYyyy(val) {
    const m = String(val || "").trim().match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
    if (!m) return Number.MAX_SAFE_INTEGER;
    return new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1])).getTime();
  }

  function findItemByUidOrAlias(uid) {
    const lower = String(uid || "").trim().toLowerCase();
    if (!lower) return null;
    return (
      state.items.find((i) => i.uid.toLowerCase() === lower) ||
      state.items.find(
        (i) => Array.isArray(i.legacyUids) && i.legacyUids.some((a) => a.toLowerCase() === lower)
      ) ||
      null
    );
  }

  function isTruncated(val) {
    return String(val || "").trim() === "########";
  }

  function formatDateCell(val) {
    if (!val || !String(val).trim()) {
      return '<span style="color:#94a3b8">—</span>';
    }
    if (isTruncated(val)) {
      return '<span class="truncated-flag" title="Truncated in source export">########</span>';
    }
    return escapeHtml(val);
  }

  function showToast(message) {
    const toast = document.getElementById("toast");
    toast.textContent = message;
    toast.classList.remove("hidden");
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(() => {
      toast.classList.add("hidden");
    }, 2800);
  }

  function copyToClipboard(text, successMsg) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(
        () => showToast(successMsg || "Copied to clipboard"),
        () => fallbackCopy(text, successMsg)
      );
    } else {
      fallbackCopy(text, successMsg);
    }
  }

  function fallbackCopy(text, successMsg) {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand("copy");
      showToast(successMsg || "Copied to clipboard");
    } catch {
      showToast("Copy failed — please copy manually");
    }
    document.body.removeChild(ta);
  }

  // ---------- Data Initialization & Edits ----------

  function loadStockData() {
    let edits = {};
    try {
      edits = JSON.parse(localStorage.getItem(STORAGE_EDITS_KEY) || "{}");
    } catch {
      edits = {};
    }

    state.items = (window.INITIAL_STOCK_DATA || []).map((row) => {
      const override = edits[row.uid] || {};
      const packSize = Number(override.packSize) > 0 ? Number(override.packSize) : (row.packSize || 1);
      const packMrp = Number(row.packMrp ?? row.mrp * (row.packSize || 1));
      const packRate = Number(row.packRate ?? row.rate * (row.packSize || 1));
      const mrp = packSize === (row.packSize || 1) ? row.mrp : Math.round((packMrp / packSize) * 10000) / 10000;
      const rate = packSize === (row.packSize || 1) ? row.rate : Math.round((packRate / packSize) * 10000) / 10000;
      const mrpValue = packSize === (row.packSize || 1) ? row.mrpValue : Math.round(row.availableQuantity * mrp * 100) / 100;

      return {
        ...row,
        packSize,
        packMrp,
        packRate,
        mrp,
        rate,
        mrpValue,
        expiryDate: override.expiryDate ?? row.expiryDate,
        invoiceDate: override.invoiceDate ?? row.invoiceDate,
        receivingDate: override.receivingDate ?? row.receivingDate,
        itemDescription: override.itemDescription ?? row.itemDescription
      };
    });

    state.vendorInvoices = (window.VENDOR_INVOICE_DATA || []).map((row) => ({ ...row }));
  }

  function saveItemEdit(uid, patch) {
    let edits = {};
    try {
      edits = JSON.parse(localStorage.getItem(STORAGE_EDITS_KEY) || "{}");
    } catch {
      edits = {};
    }
    edits[uid] = { ...(edits[uid] || {}), ...patch };
    localStorage.setItem(STORAGE_EDITS_KEY, JSON.stringify(edits));
    loadStockData();
    applyFiltersAndRender();
  }

  function resetAllEdits() {
    localStorage.removeItem(STORAGE_EDITS_KEY);
    loadStockData();
    applyFiltersAndRender();
    showToast("Restored original PDF stock report data");
  }

  // ---------- Base URL & QR Generation ----------

  function normalizeBaseUrl(url) {
    if (!url) return "";
    return url.trim().replace(/\/+$/, "");
  }

  function getActiveBaseUrl() {
    if (state.customBaseUrl) {
      return normalizeBaseUrl(state.customBaseUrl);
    }
    const { protocol, hostname, origin, pathname } = window.location;
    if (protocol === "http:" || protocol === "https:") {
      const isLocalhost = hostname === "localhost" || hostname === "127.0.0.1";
      if (isLocalhost) {
        if (state.useLanInLocal && state.detectedLanUrl) {
          return state.detectedLanUrl;
        }
        return LIVE_PRODUCTION_URL;
      }
      const cleanPath = pathname.endsWith("/index.html")
        ? pathname.slice(0, -"/index.html".length)
        : pathname.replace(/\/+$/, "");
      return origin + (cleanPath && cleanPath !== "/" ? cleanPath : "");
    }
    return LIVE_PRODUCTION_URL;
  }

  function buildItemUrl(uid) {
    const base = getActiveBaseUrl();
    const separator = base.includes("?") ? "&" : "?";
    return `${base}${separator}item=${encodeURIComponent(uid)}`;
  }

  function buildVendorUrl(vendorName) {
    const base = getActiveBaseUrl();
    const separator = base.includes("?") ? "&" : "?";
    return `${base}${separator}vendor=${encodeURIComponent(vendorName)}`;
  }

  function buildQrSvg(text, title) {
    if (typeof window.qrcode !== "function") {
      return '<div style="font-size:11px;color:#dc2626">QR lib missing</div>';
    }
    const qr = window.qrcode(0, "M");
    qr.addData(text);
    qr.make();
    return qr.createSvgTag({
      cellSize: 5,
      margin: 4,
      scalable: true,
      title: title || "QR Code"
    });
  }

  function downloadQrPng(text, filename, captionLines) {
    if (typeof window.qrcode !== "function") {
      showToast("QR library unavailable");
      return;
    }
    const qr = window.qrcode(0, "M");
    qr.addData(text);
    qr.make();

    const modules = qr.getModuleCount();
    const scale = 10;
    const quiet = 24;
    const qrSize = modules * scale + quiet * 2;
    const headerHeight = captionLines && captionLines.length ? 86 : 0;

    const canvas = document.createElement("canvas");
    canvas.width = qrSize;
    canvas.height = qrSize + headerHeight;
    const ctx = canvas.getContext("2d");

    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    for (let r = 0; r < modules; r++) {
      for (let c = 0; c < modules; c++) {
        ctx.fillStyle = qr.isDark(r, c) ? "#0f172a" : "#ffffff";
        ctx.fillRect(quiet + c * scale, quiet + r * scale, scale, scale);
      }
    }

    if (captionLines && captionLines.length) {
      ctx.fillStyle = "#e2e8f0";
      ctx.fillRect(20, qrSize - 4, canvas.width - 40, 1);

      ctx.fillStyle = "#0f172a";
      ctx.textAlign = "center";
      ctx.font = "bold 17px sans-serif";
      ctx.fillText(captionLines[0] || "", canvas.width / 2, qrSize + 24, canvas.width - 28);

      ctx.fillStyle = "#0f766e";
      ctx.font = "bold 14px sans-serif";
      ctx.fillText(captionLines[1] || "", canvas.width / 2, qrSize + 48, canvas.width - 28);

      ctx.fillStyle = "#64748b";
      ctx.font = "12px sans-serif";
      ctx.fillText(captionLines[2] || "", canvas.width / 2, qrSize + 68, canvas.width - 28);
    }

    const link = document.createElement("a");
    link.download = filename || "stock-qr.png";
    link.href = canvas.toDataURL("image/png");
    link.click();
    showToast("QR PNG downloaded");
  }

  async function detectNetworkInfo() {
    const host = window.location.hostname;
    const isLocal = host === "localhost" || host === "127.0.0.1";
    if (window.location.protocol === "file:" || !isLocal) {
      updateQrBanner();
      return;
    }
    try {
      const res = await fetch("/api/network-info", { cache: "no-store" });
      if (res.ok) {
        const data = await res.json();
        if (data && data.lanUrl) {
          state.detectedLanUrl = data.lanUrl;
        }
      }
    } catch {
      // Static hosting without Node server; safe to ignore
    }
    updateQrBanner();
    renderCurrentView();
  }

  function updateQrBanner() {
    const activeUrl = getActiveBaseUrl();
    const display = document.getElementById("activeBaseUrlDisplay");
    const hint = document.getElementById("qrBannerHint");
    const dot = document.getElementById("qrStatusDot");
    const input = document.getElementById("customBaseUrlInput");

    display.textContent = activeUrl;
    if (input && !input.value && state.customBaseUrl) {
      input.value = state.customBaseUrl;
    }

    if (state.detectedLanUrl && activeUrl.startsWith(state.detectedLanUrl)) {
      dot.classList.remove("warn");
      hint.textContent = "Same Wi-Fi local LAN scanning active";
    } else if (activeUrl.startsWith(LIVE_PRODUCTION_URL)) {
      dot.classList.remove("warn");
      hint.textContent = "Live Vercel URL active — scanning any QR opens this medicine online!";
    } else if (activeUrl.includes("localhost") || activeUrl.includes("127.0.0.1")) {
      dot.classList.add("warn");
      hint.textContent = "Localhost active — switch to live URL for mobile scanning.";
    } else {
      dot.classList.remove("warn");
      hint.textContent = "Scannable deep-links active";
    }
  }

  let qrObserver = null;

  function hydrateLazyQrs(rootEl, eager = false) {
    const nodes = (rootEl || document).querySelectorAll("[data-qr-url]:not([data-qr-rendered])");
    if (!nodes.length) return;

    const renderNode = (el) => {
      if (el.dataset.qrRendered) return;
      el.innerHTML = buildQrSvg(el.dataset.qrUrl, el.dataset.qrTitle || "QR Code");
      el.dataset.qrRendered = "1";
    };

    if (eager || typeof IntersectionObserver !== "function") {
      nodes.forEach(renderNode);
      return;
    }

    if (qrObserver) qrObserver.disconnect();
    qrObserver = new IntersectionObserver(
      (entries, obs) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            renderNode(entry.target);
            obs.unobserve(entry.target);
          }
        });
      },
      { rootMargin: "220px" }
    );
    nodes.forEach((n) => qrObserver.observe(n));
  }

  // ---------- Visual Icons by SubCategory ----------

  function getCategoryClass(subCat) {
    const s = normalizeSubCategory(subCat);
    if (s === "CONSUMABLES") return "cat-pop";
    return "cat-cast";
  }

  function getCategorySvg(subCat) {
    const s = normalizeSubCategory(subCat);
    if (s === "CONSUMABLES") {
      return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
        <path d="M18 2l4 4M17 7l3-3M19 9L8.7 19.3c-1 1-2.5 1-3.4 0l-.6-.6c-1-1-1-2.5 0-3.4L15 5M9 11l4 4M5 19l-3 3"/>
      </svg>`;
    }
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
      <path d="M10.5 20.5 19 12a4.95 4.95 0 1 0-7-7L3.5 13.5a4.95 4.95 0 1 0 7 7Z"/>
      <path d="m8.5 8.5 7 7"/>
    </svg>`;
  }

  // ---------- Filtering & Sorting ----------

  function populateFilterControls() {
    const vendorSelect = document.getElementById("vendorFilter");
    const stockVendors = new Map();
    const subCats = new Set();

    state.items.forEach((item) => {
      if (item.vendorId && item.vendorName) {
        stockVendors.set(item.vendorId, `${item.vendorName} (ID: ${item.vendorId})`);
      }
      subCats.add(normalizeSubCategory(item.subCategoryName));
    });

    const sortedStockVendors = Array.from(stockVendors.entries()).sort((a, b) =>
      a[1].localeCompare(b[1])
    );
    const gstVendors = Array.from(new Set(state.vendorInvoices.map((v) => v.vendorName))).sort();

    vendorSelect.innerHTML = '<option value="all">All Vendors (Stock &amp; GST)</option>';

    const stockGroup = document.createElement("optgroup");
    stockGroup.label = `Stock Report Vendors (${sortedStockVendors.length})`;
    sortedStockVendors.forEach(([id, label]) => {
      const opt = document.createElement("option");
      opt.value = id;
      opt.textContent = label;
      stockGroup.appendChild(opt);
    });
    vendorSelect.appendChild(stockGroup);

    if (gstVendors.length) {
      const gstGroup = document.createElement("optgroup");
      gstGroup.label = `GST Purchase Register (${gstVendors.length})`;
      gstVendors.forEach((name) => {
        const opt = document.createElement("option");
        opt.value = `gst:${name}`;
        opt.textContent = name;
        gstGroup.appendChild(opt);
      });
      vendorSelect.appendChild(gstGroup);
    }

    const chipGroup = document.getElementById("categoryChips");
    const subList = ["all", ...Array.from(subCats).sort()];
    chipGroup.innerHTML = subList
      .map((cat) => {
        const count =
          cat === "all"
            ? state.items.length
            : state.items.filter((i) => normalizeSubCategory(i.subCategoryName) === cat).length;
        const label = cat === "all" ? `All (${count})` : `${cat} (${count})`;
        const activeClass = state.subCategory === cat ? "active" : "";
        return `<button type="button" class="chip ${activeClass}" data-subcat="${escapeHtml(cat)}">${escapeHtml(label)}</button>`;
      })
      .join("");
  }

  function applyFilters() {
    const q = state.search.trim().toLowerCase();
    const isGstVendorFilter = state.vendorId.startsWith("gst:");
    const gstVendorName = isGstVendorFilter ? state.vendorId.slice(4) : "";

    let list = state.items.filter((item) => {
      if (state.subCategory !== "all" && normalizeSubCategory(item.subCategoryName) !== state.subCategory) {
        return false;
      }
      if (state.vendorId !== "all" && !isGstVendorFilter && item.vendorId !== state.vendorId) {
        return false;
      }
      if (isGstVendorFilter && item.vendorName.toLowerCase() !== gstVendorName.toLowerCase()) {
        return false;
      }
      if (!q) return true;
      const haystack = [
        item.uid,
        item.itemId,
        item.itemName,
        item.batchNo,
        item.invoiceNo,
        item.receivingNo,
        item.vendorName,
        item.vendorId,
        item.manufacturerName,
        item.subCategoryName,
        normalizeSubCategory(item.subCategoryName),
        item.categoryName,
        item.expiryDate
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(q);
    });

    const sortMode = state.sort;
    if (sortMode === "mrpValueDesc") {
      list = [...list].sort((a, b) => b.mrpValue - a.mrpValue);
    } else if (sortMode === "mrpDesc") {
      list = [...list].sort((a, b) => b.mrp - a.mrp);
    } else if (sortMode === "qtyAsc") {
      list = [...list].sort((a, b) => a.availableQuantity - b.availableQuantity);
    } else if (sortMode === "qtyDesc") {
      list = [...list].sort((a, b) => b.availableQuantity - a.availableQuantity);
    } else if (sortMode === "expiryAsc") {
      list = [...list].sort((a, b) => parseDdMmYyyy(a.expiryDate) - parseDdMmYyyy(b.expiryDate));
    } else if (sortMode === "nameAsc") {
      list = [...list].sort((a, b) => a.itemName.localeCompare(b.itemName));
    }

    state.filteredItems = list;

    let vendorList = state.vendorInvoices.filter((inv) => {
      if (isGstVendorFilter && inv.vendorName !== gstVendorName) {
        return false;
      }
      if (!q) return true;
      const haystack = [
        inv.uid,
        inv.invoiceNo,
        inv.vendorName,
        inv.gstinNo,
        inv.invoiceDate,
        inv.receivingDate,
        inv.gstType
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(q);
    });

    state.filteredVendorInvoices = vendorList;
  }

  // ---------- Rendering ----------

  function renderKPIs() {
    const items = state.filteredItems;
    const totalUnits = items.reduce((sum, i) => sum + Number(i.availableQuantity || 0), 0);
    const totalMrpValue = items.reduce((sum, i) => sum + Number(i.mrpValue || 0), 0);
    const totalCost = items.reduce(
      (sum, i) => sum + Number(i.availableQuantity || 0) * Number(i.rate || 0),
      0
    );
    const uniqueIds = new Set(items.map((i) => i.itemId)).size;
    const stockVendorCount = new Set(items.map((i) => i.vendorName).filter(Boolean)).size;
    const gstVendorCount = new Set(state.filteredVendorInvoices.map((v) => v.vendorName)).size;
    const gstNetTotal = state.filteredVendorInvoices.reduce((s, v) => s + Number(v.netAmount || 0), 0);
    const lowStockCount = items.filter((i) => Number(i.availableQuantity) <= 5).length;

    const kpiGrid = document.getElementById("kpiGrid");
    kpiGrid.innerHTML = `
      <button type="button" class="kpi-card clickable" data-eval="valuation" title="Click to view full valuation & margin breakdown">
        <div class="kpi-top-row">
          <div class="kpi-label">Total Stock MRP Value</div>
          <span class="kpi-open-pill">Details</span>
        </div>
        <div class="kpi-value" style="color:var(--primary)">${formatCurrency(totalMrpValue)}</div>
        <div class="kpi-sub">Trade Value: ${formatCurrency(totalCost)} • Smart Pack Size</div>
      </button>
      <button type="button" class="kpi-card clickable" data-eval="stock" title="Click to view stock & category breakdown">
        <div class="kpi-top-row">
          <div class="kpi-label">Available Stock</div>
          <span class="kpi-open-pill">Details</span>
        </div>
        <div class="kpi-value">${totalUnits.toLocaleString("en-IN")} Pcs</div>
        <div class="kpi-sub">${items.length} Batches • ${uniqueIds} Unique Items</div>
      </button>
      <button type="button" class="kpi-card clickable" data-eval="vendors" title="Click to view GST vendors & all stock suppliers">
        <div class="kpi-top-row">
          <div class="kpi-label">Vendors &amp; GST Register</div>
          <span class="kpi-open-pill">Details</span>
        </div>
        <div class="kpi-value">${stockVendorCount} Stock / ${gstVendorCount} GST</div>
        <div class="kpi-sub">${state.filteredVendorInvoices.length} GST Invoices • Net ${formatCurrency(gstNetTotal)}</div>
      </button>
      <button type="button" class="kpi-card clickable" data-eval="health" title="Click to view low stock & expiry timeline">
        <div class="kpi-top-row">
          <div class="kpi-label">Stock Health</div>
          <span class="kpi-open-pill">Details</span>
        </div>
        <div class="kpi-value">${lowStockCount === 0 ? "Optimal" : `${lowStockCount} Low Qty`}</div>
        <div class="kpi-sub">${lowStockCount > 0 ? "Batches with ≤ 5 pcs flagged" : "All visible batches > 5 pcs"}</div>
      </button>
    `;
  }

  function openEvaluationModal(evalType) {
    const items = state.filteredItems;
    const eyebrow = document.getElementById("evalModalEyebrow");
    const title = document.getElementById("evalModalTitle");
    const body = document.getElementById("evalModalBody");

    const totalUnits = items.reduce((s, i) => s + Number(i.availableQuantity || 0), 0);
    const totalMrp = items.reduce((s, i) => s + Number(i.mrpValue || 0), 0);
    const totalCost = items.reduce((s, i) => s + Number(i.availableQuantity || 0) * Number(i.rate || 0), 0);
    const totalMargin = totalMrp - totalCost;
    const marginPct = totalMrp > 0 ? ((totalMargin / totalMrp) * 100).toFixed(1) : "0.0";

    if (evalType === "valuation") {
      eyebrow.textContent = "Smart Pack-Adjusted Financial Valuation (÷1 / ÷10 / ÷15 / ÷30)";
      title.textContent = "Stock MRP Value, Trade Value & Margin Breakdown";
      const sorted = [...items].sort((a, b) => b.mrpValue - a.mrpValue);
      body.innerHTML = `
        <div class="eval-summary-grid">
          <div class="eval-stat">
            <div class="kpi-label">Total Stock MRP Value</div>
            <div class="kpi-value" style="color:var(--primary);font-size:1.25rem;">${formatCurrency(totalMrp)}</div>
          </div>
          <div class="eval-stat">
            <div class="kpi-label">Total Stock Trade Value</div>
            <div class="kpi-value" style="font-size:1.25rem;">${formatCurrency(totalCost)}</div>
          </div>
          <div class="eval-stat">
            <div class="kpi-label">Gross Margin (${marginPct}%)</div>
            <div class="kpi-value" style="color:var(--success);font-size:1.25rem;">${formatCurrency(totalMargin)}</div>
          </div>
        </div>
        <p class="muted-text" style="margin-bottom:10px;">Consumables &amp; bottles/syrups/gels/injections use 1-pc pricing (÷1); tablet/capsule strips use 10/15/30-pc conversion. Click any row to view details or adjust its Pack Size:</p>
        <div class="eval-table-wrap">
          <table class="ledger-table">
            <thead>
              <tr>
                <th>ItemName</th>
                <th>Pack</th>
                <th class="num">Qty (Pcs)</th>
                <th class="num">Rate / Pc</th>
                <th class="num">MRP / Pc</th>
                <th class="num">Pack MRP</th>
                <th class="num">Trade Value</th>
                <th class="num">MRP Value</th>
                <th class="num">Margin</th>
              </tr>
            </thead>
            <tbody>
              ${sorted
                .map((i) => {
                  const cost = i.availableQuantity * i.rate;
                  const margin = i.mrpValue - cost;
                  const pSize = i.packSize || 1;
                  return `
                    <tr class="eval-row-clickable" data-eval-open-item="${escapeHtml(i.uid)}">
                      <td><strong>${escapeHtml(i.itemName)}</strong></td>
                      <td><span class="badge ${pSize === 1 ? "badge-blue" : "badge-slate"}">${pSize} pc${pSize > 1 ? "s" : ""}</span></td>
                      <td class="num">${i.availableQuantity}</td>
                      <td class="num">${formatCurrency(i.rate)}</td>
                      <td class="num">${formatCurrency(i.mrp)}</td>
                      <td class="num" style="color:var(--text-subtle);">${formatCurrency(i.packMrp ?? i.mrp * pSize)}</td>
                      <td class="num">${formatCurrency(cost)}</td>
                      <td class="num"><strong>${formatCurrency(i.mrpValue)}</strong></td>
                      <td class="num" style="color:var(--success);font-weight:700;">+${formatCurrency(margin)}</td>
                    </tr>
                  `;
                })
                .join("")}
            </tbody>
          </table>
        </div>
      `;
    } else if (evalType === "stock") {
      eyebrow.textContent = "Inventory & Category Evaluation";
      title.textContent = "Available Stock by Category & Batch";
      const bySubCat = new Map();
      items.forEach((i) => {
        const key = normalizeSubCategory(i.subCategoryName);
        if (!bySubCat.has(key)) bySubCat.set(key, { name: key, batches: 0, units: 0, mrpValue: 0 });
        const entry = bySubCat.get(key);
        entry.batches += 1;
        entry.units += Number(i.availableQuantity || 0);
        entry.mrpValue += Number(i.mrpValue || 0);
      });

      body.innerHTML = `
        <div class="eval-summary-grid">
          <div class="eval-stat">
            <div class="kpi-label">Total Units</div>
            <div class="kpi-value" style="font-size:1.25rem;">${totalUnits.toLocaleString("en-IN")} Units</div>
          </div>
          <div class="eval-stat">
            <div class="kpi-label">Unique Products / Batches</div>
            <div class="kpi-value" style="font-size:1.25rem;">${new Set(items.map((i) => i.itemId)).size} / ${items.length}</div>
          </div>
          <div class="eval-stat">
            <div class="kpi-label">Sub-Categories</div>
            <div class="kpi-value" style="font-size:1.25rem;">${bySubCat.size}</div>
          </div>
        </div>
        <div class="eval-table-wrap" style="margin-bottom:16px;">
          <table class="ledger-table">
            <thead>
              <tr>
                <th>SubCategoryName</th>
                <th class="num">Batches</th>
                <th class="num">Total Units</th>
                <th class="num">MRP Valuation</th>
              </tr>
            </thead>
            <tbody>
              ${Array.from(bySubCat.values())
                .map(
                  (c) => `
                  <tr>
                    <td><span class="badge badge-teal">${escapeHtml(c.name)}</span></td>
                    <td class="num">${c.batches}</td>
                    <td class="num"><strong>${c.units.toLocaleString("en-IN")}</strong></td>
                    <td class="num"><strong>${formatCurrency(c.mrpValue)}</strong></td>
                  </tr>
                `
                )
                .join("")}
            </tbody>
          </table>
        </div>
        <p class="muted-text" style="margin-bottom:10px;">All matching batches (${items.length} — click any row to open its full details &amp; QR code):</p>
        <div class="eval-table-wrap">
          <table class="ledger-table">
            <thead>
              <tr>
                <th>ItemId</th>
                <th>ItemName</th>
                <th>BatchNo</th>
                <th class="num">AvailableQty</th>
                <th>ExpiryDate</th>
              </tr>
            </thead>
            <tbody>
              ${items
                .map(
                  (i) => `
                  <tr class="eval-row-clickable" data-eval-open-item="${escapeHtml(i.uid)}">
                    <td>${escapeHtml(i.itemId)}</td>
                    <td><strong>${escapeHtml(i.itemName)}</strong></td>
                    <td>${escapeHtml(i.batchNo)}</td>
                    <td class="num"><strong>${i.availableQuantity}</strong></td>
                    <td>${escapeHtml(i.expiryDate)}</td>
                  </tr>
                `
                )
                .join("")}
            </tbody>
          </table>
        </div>
      `;
    } else if (evalType === "vendors") {
      eyebrow.textContent = "GST Purchase Register & Stock Suppliers";
      title.textContent = "All Vendors, GSTIN & Invoice Summary";

      const gstInvoices = state.filteredVendorInvoices;
      const gstVendors = groupVendorsByName(gstInvoices);
      const totalInvAmt = gstInvoices.reduce((s, r) => s + Number(r.invoiceAmount || 0), 0);
      const totalDiscAmt = gstInvoices.reduce((s, r) => s + Number(r.discountAmount || 0), 0);
      const totalGstAmt = gstInvoices.reduce((s, r) => s + Number(r.gstAmount || 0), 0);
      const totalNetAmt = gstInvoices.reduce((s, r) => s + Number(r.netAmount || 0), 0);

      const byStockVendor = new Map();
      items.forEach((i) => {
        const vKey = i.vendorId || "DIRECT";
        const vName = i.vendorName || "Direct / Unassigned";
        if (!byStockVendor.has(vKey)) {
          byStockVendor.set(vKey, {
            vendorId: i.vendorId || "—",
            vendorName: vName,
            batches: 0,
            units: 0,
            mrpValue: 0,
            invoices: new Set()
          });
        }
        const v = byStockVendor.get(vKey);
        v.batches += 1;
        v.units += Number(i.availableQuantity || 0);
        v.mrpValue += Number(i.mrpValue || 0);
        if (i.invoiceNo) v.invoices.add(i.invoiceNo);
      });
      const sortedStockVendors = Array.from(byStockVendor.values()).sort((a, b) => b.mrpValue - a.mrpValue);

      body.innerHTML = `
        <div class="eval-summary-grid">
          <div class="eval-stat">
            <div class="kpi-label">Stock Vendors / GST Vendors</div>
            <div class="kpi-value" style="font-size:1.25rem;">${sortedStockVendors.length} / ${gstVendors.length}</div>
          </div>
          <div class="eval-stat">
            <div class="kpi-label">Total GST (CGST &amp; SGST)</div>
            <div class="kpi-value" style="color:var(--primary);font-size:1.25rem;">${formatCurrency(totalGstAmt)}</div>
          </div>
          <div class="eval-stat">
            <div class="kpi-label">GST Register Net Total</div>
            <div class="kpi-value" style="color:var(--success);font-size:1.25rem;">${formatCurrency(totalNetAmt)}</div>
          </div>
        </div>
        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:10px;flex-wrap:wrap;">
          <p class="muted-text">Click any GST Vendor below to open their GSTIN, Invoices &amp; QR code (Inv: ${formatCurrency(totalInvAmt)}, Disc: ${formatCurrency(totalDiscAmt)}):</p>
          <button type="button" class="btn btn-xs btn-primary" id="evalOpenVendorsTabBtn">Open Full Vendors Tab</button>
        </div>
        <div class="eval-table-wrap" style="margin-bottom:18px;">
          <table class="ledger-table">
            <thead>
              <tr>
                <th>VendorName</th>
                <th>GSTINNo</th>
                <th class="num">Invoices</th>
                <th class="num">InvoiceAmt</th>
                <th class="num">Discount</th>
                <th class="num">GST</th>
                <th class="num">NetAmount</th>
              </tr>
            </thead>
            <tbody>
              ${gstVendors
                .map(
                  (v) => `
                  <tr class="eval-row-clickable" data-eval-open-vendor="${escapeHtml(v.vendorName)}">
                    <td><strong>${escapeHtml(v.vendorName)}</strong></td>
                    <td><code>${escapeHtml(v.gstinNo)}</code></td>
                    <td class="num">${v.invoices.length}</td>
                    <td class="num">${formatCurrency(v.totalInvoiceAmount)}</td>
                    <td class="num">${formatCurrency(v.totalDiscountAmount)}</td>
                    <td class="num">${formatCurrency(v.totalGstAmount)}</td>
                    <td class="num"><strong>${formatCurrency(v.totalNetAmount)}</strong></td>
                  </tr>
                `
                )
                .join("")}
            </tbody>
          </table>
        </div>
        <p class="muted-text" style="margin-bottom:10px;">Stock Report Vendors (${sortedStockVendors.length} suppliers across ${items.length} batches):</p>
        <div class="eval-table-wrap">
          <table class="ledger-table">
            <thead>
              <tr>
                <th>VendorId</th>
                <th>VendorName</th>
                <th class="num">Batches</th>
                <th class="num">Units</th>
                <th class="num">MRP Value</th>
                <th>Invoices</th>
              </tr>
            </thead>
            <tbody>
              ${sortedStockVendors
                .map(
                  (v) => `
                  <tr>
                    <td><strong>${escapeHtml(v.vendorId)}</strong></td>
                    <td><strong>${escapeHtml(v.vendorName)}</strong></td>
                    <td class="num">${v.batches}</td>
                    <td class="num">${v.units.toLocaleString("en-IN")}</td>
                    <td class="num"><strong>${formatCurrency(v.mrpValue)}</strong></td>
                    <td>${v.invoices.size ? escapeHtml(Array.from(v.invoices).slice(0, 6).join(", ")) + (v.invoices.size > 6 ? ` (+${v.invoices.size - 6} more)` : "") : "—"}</td>
                  </tr>
                `
                )
                .join("")}
            </tbody>
          </table>
        </div>
      `;
    } else {
      eyebrow.textContent = "Stock Health & Expiry Monitor";
      title.textContent = "Low Stock Alerts & Expiry Timeline";
      const byExpiry = [...items].sort((a, b) => parseDdMmYyyy(a.expiryDate) - parseDdMmYyyy(b.expiryDate));
      const lowBatches = items.filter((i) => i.availableQuantity <= 5);

      body.innerHTML = `
        <div class="eval-summary-grid">
          <div class="eval-stat">
            <div class="kpi-label">Low Qty Batches (≤ 5)</div>
            <div class="kpi-value" style="color:${lowBatches.length ? "var(--warning)" : "var(--success)"};font-size:1.25rem;">${lowBatches.length}</div>
          </div>
          <div class="eval-stat">
            <div class="kpi-label">Nearest Expiry</div>
            <div class="kpi-value" style="font-size:1.25rem;">${escapeHtml(byExpiry[0]?.expiryDate || "—")}</div>
          </div>
          <div class="eval-stat">
            <div class="kpi-label">Farthest Expiry</div>
            <div class="kpi-value" style="font-size:1.25rem;">${escapeHtml(byExpiry[byExpiry.length - 1]?.expiryDate || "—")}</div>
          </div>
        </div>
        <p class="muted-text" style="margin-bottom:10px;">Sorted by nearest Expiry Date (click any batch to inspect &amp; scan QR):</p>
        <div class="eval-table-wrap">
          <table class="ledger-table">
            <thead>
              <tr>
                <th>Status</th>
                <th>ExpiryDate</th>
                <th>ItemName</th>
                <th>BatchNo</th>
                <th class="num">AvailableQty</th>
                <th class="num">MRPValue</th>
              </tr>
            </thead>
            <tbody>
              ${byExpiry
                .map((i) => {
                  const isLow = i.availableQuantity <= 5;
                  return `
                    <tr class="eval-row-clickable" data-eval-open-item="${escapeHtml(i.uid)}">
                      <td><span class="badge ${isLow ? "badge-amber" : "badge-green"}">${isLow ? "Low Stock" : "Healthy"}</span></td>
                      <td><strong>${escapeHtml(i.expiryDate)}</strong></td>
                      <td><strong>${escapeHtml(i.itemName)}</strong></td>
                      <td>${escapeHtml(i.batchNo)}</td>
                      <td class="num"><strong>${i.availableQuantity}</strong></td>
                      <td class="num">${formatCurrency(i.mrpValue)}</td>
                    </tr>
                  `;
                })
                .join("")}
            </tbody>
          </table>
        </div>
      `;
    }

    openModal("evalModal");
  }

  function renderPaginationBar(viewKey, shown, total, noun) {
    if (shown >= total) return "";
    const step = DEFAULT_PAGE_LIMITS[viewKey] || 36;
    const remaining = total - shown;
    return `
      <div class="pagination-bar no-print" style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-top:18px;padding:12px 16px;background:var(--surface);border:1px solid var(--border);border-radius:var(--radius-md);">
        <div style="font-size:0.86rem;color:var(--text-muted);">
          Showing <strong>${shown}</strong> of <strong>${total}</strong> ${escapeHtml(noun)}
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button type="button" class="btn btn-sm btn-secondary" data-show-more="${escapeHtml(viewKey)}" data-step="${step}">
            Show ${Math.min(step, remaining)} More
          </button>
          <button type="button" class="btn btn-sm btn-primary" data-show-all="${escapeHtml(viewKey)}">
            Show All (${total})
          </button>
        </div>
      </div>
    `;
  }

  function renderCardsView(items) {
    if (!items.length) {
      return `<div class="empty-state"><h3>No matching stock batches found</h3><p>Try clearing search or category filters.</p></div>`;
    }

    const limit = state.pageLimits.cards || DEFAULT_PAGE_LIMITS.cards;
    const visible = items.slice(0, limit);

    const cardsHtml = visible
      .map((item) => {
        const itemUrl = buildItemUrl(item.uid);
        const subCatLabel = normalizeSubCategory(item.subCategoryName);
        const qtyBadge =
          item.availableQuantity <= 5
            ? `<span class="badge badge-amber">Low Qty: ${item.availableQuantity}</span>`
            : `<span class="badge badge-green">In Stock: ${item.availableQuantity}</span>`;
        const expiryBadge = isTruncated(item.expiryDate)
          ? `<span class="badge badge-slate">Exp: ########</span>`
          : `<span class="badge badge-blue">Exp: ${escapeHtml(item.expiryDate || "—")}</span>`;

        const invDisplay = item.invoiceNo || "—";
        const recvDisplay = item.receivingNo && item.receivingNo !== "0" ? `#${item.receivingNo}` : "—";
        const vendorLabel = item.vendorId ? `Vendor (ID ${escapeHtml(item.vendorId)})` : "Vendor";
        const vendorText = item.vendorName || "Direct / Unassigned";

        return `
          <article class="stock-card" data-uid="${escapeHtml(item.uid)}">
            <div class="card-head">
              <div class="card-visual ${getCategoryClass(item.subCategoryName)}" aria-hidden="true">
                ${getCategorySvg(item.subCategoryName)}
              </div>
              <div class="card-title-wrap">
                <div class="card-badges">
                  <span class="badge badge-teal">${escapeHtml(subCatLabel)}</span>
                  ${qtyBadge}
                  ${expiryBadge}
                </div>
                <h3 class="card-title">${escapeHtml(item.itemName)}</h3>
                <div class="card-sub">Item ID: <strong>${escapeHtml(item.itemId)}</strong> • Mfr: ${escapeHtml(item.manufacturerName || "—")}</div>
              </div>
            </div>

            <div class="card-pricing">
              <div>
                <div class="metric-label">MRP / Pc</div>
                <div class="metric-val">${formatCurrency(item.mrp)}</div>
              </div>
              <div>
                <div class="metric-label">Rate / Pc</div>
                <div class="metric-val">${formatCurrency(item.rate)}</div>
              </div>
              <div>
                <div class="metric-label">MRP Value</div>
                <div class="metric-val highlight">${formatCurrency(item.mrpValue)}</div>
              </div>
            </div>

            <div class="card-specs">
              <div class="spec-item">
                <div class="spec-k">Batch No</div>
                <div class="spec-v tabular">${escapeHtml(item.batchNo)}</div>
              </div>
              <div class="spec-item">
                <div class="spec-k">Invoice / Recv</div>
                <div class="spec-v">${escapeHtml(invDisplay)} • ${escapeHtml(recvDisplay)}</div>
              </div>
              <div class="spec-item" style="grid-column: 1 / -1">
                <div class="spec-k">${vendorLabel}</div>
                <div class="spec-v" title="${escapeHtml(vendorText)}">${escapeHtml(vendorText)}</div>
              </div>
            </div>

            <div class="card-qr-strip">
              <div class="qr-thumb-box" data-open-item="${escapeHtml(item.uid)}" title="Click to enlarge QR &amp; view full showcase">
                <div class="qr-thumb" data-qr-url="${escapeHtml(itemUrl)}" data-qr-title="QR for ${escapeHtml(item.itemName)}"></div>
                <div class="qr-thumb-meta">
                  <strong>Scan Item QR</strong>
                  Opens batch sheet
                </div>
              </div>
              <div class="card-actions">
                <button type="button" class="btn btn-sm btn-secondary" data-download-qr="${escapeHtml(item.uid)}" title="Download QR PNG">
                  QR PNG
                </button>
                <button type="button" class="btn btn-sm btn-primary" data-open-item="${escapeHtml(item.uid)}">
                  Details
                </button>
              </div>
            </div>
          </article>
        `;
      })
      .join("");

    return `<div class="cards-grid">${cardsHtml}</div>${renderPaginationBar("cards", visible.length, items.length, "batches")}`;
  }

  function renderGroupedView(items) {
    if (!items.length) {
      return `<div class="empty-state"><h3>No matching products found</h3></div>`;
    }

    const groups = new Map();
    items.forEach((item) => {
      if (!groups.has(item.itemId)) {
        groups.set(item.itemId, {
          itemId: item.itemId,
          itemName: item.itemName,
          subCategoryName: normalizeSubCategory(item.subCategoryName),
          manufacturerName: item.manufacturerName,
          batches: [],
          totalQty: 0,
          totalMrpValue: 0
        });
      }
      const g = groups.get(item.itemId);
      g.batches.push(item);
      g.totalQty += Number(item.availableQuantity || 0);
      g.totalMrpValue += Number(item.mrpValue || 0);
    });

    const allGroups = Array.from(groups.values());
    const limit = state.pageLimits.grouped || DEFAULT_PAGE_LIMITS.grouped;
    const visibleGroups = allGroups.slice(0, limit);

    const html = visibleGroups
      .map((g) => {
        return `
          <div class="group-card">
            <div class="group-header">
              <div style="display:flex;align-items:center;gap:12px;">
                <div class="card-visual ${getCategoryClass(g.subCategoryName)}">${getCategorySvg(g.subCategoryName)}</div>
                <div>
                  <div class="card-badges">
                    <span class="badge badge-teal">${escapeHtml(g.subCategoryName)}</span>
                    <span class="badge badge-slate">Item ID: ${escapeHtml(g.itemId)}</span>
                    <span class="badge badge-green">${g.batches.length} Batch${g.batches.length > 1 ? "es" : ""}</span>
                  </div>
                  <h3 style="margin:2px 0 0;font-size:1.1rem;">${escapeHtml(g.itemName)}</h3>
                  <div class="card-sub">Manufacturer: ${escapeHtml(g.manufacturerName || "—")}</div>
                </div>
              </div>
              <div style="text-align:right;">
                <div class="metric-label">Combined Stock • Valuation</div>
                <div class="metric-val highlight tabular" style="font-size:1.15rem;">
                  ${g.totalQty.toLocaleString("en-IN")} Units • ${formatCurrency(g.totalMrpValue)}
                </div>
              </div>
            </div>

            <div class="group-batches">
              ${g.batches
                .map(
                  (b) => `
                  <div class="mini-batch">
                    <div class="mini-batch-top">
                      <strong>Batch: ${escapeHtml(b.batchNo)}</strong>
                      <span class="badge ${b.availableQuantity <= 5 ? "badge-amber" : "badge-green"}">Qty: ${b.availableQuantity}</span>
                    </div>
                    <div style="font-size:0.8rem;color:var(--text-muted);">
                      MRP: <strong>${formatCurrency(b.mrp)}</strong> • Rate: ${formatCurrency(b.rate)} • Val: <strong>${formatCurrency(b.mrpValue)}</strong>
                    </div>
                    <div style="font-size:0.78rem;color:var(--text-subtle);">
                      Exp: ${escapeHtml(b.expiryDate || "—")} • Inv: ${escapeHtml(b.invoiceNo || "—")} • Recv ${b.receivingNo && b.receivingNo !== "0" ? "#" + escapeHtml(b.receivingNo) : "—"}
                    </div>
                    <div style="display:flex;gap:6px;margin-top:4px;">
                      <button type="button" class="btn btn-xs btn-primary" data-open-item="${escapeHtml(b.uid)}">Open QR &amp; Details</button>
                      <button type="button" class="btn btn-xs btn-secondary" data-download-qr="${escapeHtml(b.uid)}">QR PNG</button>
                    </div>
                  </div>
                `
                )
                .join("")}
            </div>
          </div>
        `;
      })
      .join("");

    return `<div class="grouped-list">${html}</div>${renderPaginationBar("grouped", visibleGroups.length, allGroups.length, "products")}`;
  }

  function renderTableView(items) {
    if (!items.length) {
      return `<div class="empty-state"><h3>No matching rows found</h3></div>`;
    }

    const presets = {
      overview: [
        { key: "itemId", label: "ItemId" },
        { key: "itemName", label: "ItemName" },
        { key: "batchNo", label: "BatchNo" },
        { key: "availableQuantity", label: "AvailQty", num: true },
        { key: "mrp", label: "MRP", num: true, money: true },
        { key: "rate", label: "Rate", num: true, money: true },
        { key: "mrpValue", label: "MRPValue", num: true, money: true },
        { key: "expiryDate", label: "ExpiryDate", date: true },
        { key: "subCategoryName", label: "SubCategory" },
        { key: "invoiceNo", label: "InvoiceNo" },
        { key: "vendorName", label: "VendorName" }
      ],
      all: [
        { key: "reportType", label: "ReportType" },
        { key: "vendorId", label: "VendorId" },
        { key: "itemId", label: "ItemId" },
        { key: "itemName", label: "ItemName" },
        { key: "batchNo", label: "BatchNo" },
        { key: "availableQuantity", label: "AvailableQuantity", num: true },
        { key: "mrp", label: "MRP", num: true, money: true },
        { key: "rate", label: "Rate", num: true, money: true },
        { key: "mrpValue", label: "MRPValue", num: true, money: true },
        { key: "expiryDate", label: "ExpiryDate", date: true },
        { key: "categoryName", label: "CategoryName" },
        { key: "subCategoryName", label: "SubCategoryName" },
        { key: "manufacturerName", label: "ManufacturerName" },
        { key: "itemDescription", label: "ItemDiscription" },
        { key: "receivingNo", label: "RecevingNo" },
        { key: "invoiceNo", label: "InvoiceNo" },
        { key: "vendorName", label: "VendorName" },
        { key: "invoiceDate", label: "InvoiceDate", date: true },
        { key: "receivingDate", label: "ReceivingDate", date: true },
        { key: "roleName", label: "RoleName" }
      ]
    };

    const cols = presets[state.tablePreset] || presets.overview;
    const limit = state.pageLimits.table || DEFAULT_PAGE_LIMITS.table;
    const visible = items.slice(0, limit);

    return `
      <div class="table-shell">
        <div class="table-controls">
          <div style="font-size:0.84rem;font-weight:600;color:var(--text-muted);">
            Complete 20-Column Medical Stock Ledger (${visible.length} of ${items.length} batches shown)
          </div>
          <div class="view-tabs">
            <button type="button" class="view-tab ${state.tablePreset === "overview" ? "active" : ""}" data-preset="overview">Essential Columns</button>
            <button type="button" class="view-tab ${state.tablePreset === "all" ? "active" : ""}" data-preset="all">All 20 Columns</button>
          </div>
        </div>
        <div class="table-scroll">
          <table class="ledger-table">
            <thead>
              <tr>
                <th>QR / Action</th>
                ${cols.map((c) => `<th class="${c.num ? "num" : ""}">${escapeHtml(c.label)}</th>`).join("")}
              </tr>
            </thead>
            <tbody>
              ${visible
                .map((row) => {
                  return `
                    <tr>
                      <td>
                        <button type="button" class="btn btn-xs btn-primary" data-open-item="${escapeHtml(row.uid)}">QR / View</button>
                      </td>
                      ${cols
                        .map((c) => {
                          const raw = row[c.key];
                          if (c.money) return `<td class="num">${formatCurrency(raw)}</td>`;
                          if (c.date) return `<td>${formatDateCell(raw)}</td>`;
                          if (c.num) return `<td class="num">${escapeHtml(raw)}</td>`;
                          return `<td>${raw ? escapeHtml(raw) : '<span style="color:#94a3b8">—</span>'}</td>`;
                        })
                        .join("")}
                    </tr>
                  `;
                })
                .join("")}
            </tbody>
          </table>
        </div>
      </div>
      ${renderPaginationBar("table", visible.length, items.length, "rows")}
    `;
  }

  function renderLabelsView(items) {
    if (!items.length) {
      return `<div class="empty-state"><h3>No items to print</h3></div>`;
    }
    const limit = state.pageLimits.labels || DEFAULT_PAGE_LIMITS.labels;
    const visible = items.slice(0, limit);

    return `
      <div class="labels-toolbar no-print">
        <div>
          <strong>Printable QR Sticker Sheet</strong>
          <div class="muted-text">Showing ${visible.length} of ${items.length} labels. Clicking "Print QR Labels" automatically prepares all ${items.length} labels for printing.</div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          ${visible.length < items.length ? `<button type="button" class="btn btn-secondary" data-show-all="labels">Load All ${items.length} Labels</button>` : ""}
          <button type="button" class="btn btn-primary" id="triggerPrintBtn">Print QR Labels (${items.length})</button>
        </div>
      </div>
      <div class="labels-grid">
        ${visible
          .map((item) => {
            const url = buildItemUrl(item.uid);
            return `
              <div class="qr-sticker">
                <div class="sticker-qr" data-qr-url="${escapeHtml(url)}" data-qr-title="Sticker QR ${escapeHtml(item.itemName)}"></div>
                <div class="sticker-info">
                  <div class="sticker-tag">${escapeHtml(normalizeSubCategory(item.subCategoryName))} • ID ${escapeHtml(item.itemId)}</div>
                  <div class="sticker-name">${escapeHtml(item.itemName)}</div>
                  <div class="sticker-meta">
                    <div><strong>Batch:</strong> ${escapeHtml(item.batchNo)} • <strong>Qty:</strong> ${item.availableQuantity}</div>
                    <div><strong>MRP:</strong> ${formatCurrency(item.mrp)} • <strong>Exp:</strong> ${escapeHtml(item.expiryDate || "—")}</div>
                    <div><strong>Inv:</strong> ${escapeHtml(item.invoiceNo || "—")} • <strong>Recv:</strong> ${item.receivingNo && item.receivingNo !== "0" ? "#" + escapeHtml(item.receivingNo) : "—"}</div>
                  </div>
                </div>
              </div>
            `;
          })
          .join("")}
      </div>
      ${renderPaginationBar("labels", visible.length, items.length, "QR labels")}
    `;
  }

  function groupVendorsByName(invoices) {
    const map = new Map();
    (invoices || []).forEach((inv) => {
      if (!map.has(inv.vendorName)) {
        map.set(inv.vendorName, {
          vendorName: inv.vendorName,
          gstinNo: inv.gstinNo,
          gstType: inv.gstType,
          invoices: [],
          totalInvoiceAmount: 0,
          totalDiscountAmount: 0,
          totalGstAmount: 0,
          totalNetAmount: 0
        });
      }
      const g = map.get(inv.vendorName);
      g.invoices.push(inv);
      g.totalInvoiceAmount += Number(inv.invoiceAmount || 0);
      g.totalDiscountAmount += Number(inv.discountAmount || 0);
      g.totalGstAmount += Number(inv.gstAmount || 0);
      g.totalNetAmount += Number(inv.netAmount || 0);
    });
    return Array.from(map.values()).sort((a, b) => a.vendorName.localeCompare(b.vendorName));
  }

  function exportVendorsCsv() {
    const headers = [
      "RecevingDate",
      "InvoiceDate",
      "InvoiceNo",
      "VendorName",
      "GSTINNo",
      "InvoiceAmount",
      "DiscountAmount",
      "GSTAmount",
      "NetAmount",
      "GSTType",
      "VendorQRURL"
    ];
    const escapeCsv = (val) => {
      const s = String(val ?? "");
      if (s.includes(",") || s.includes('"') || s.includes("\n")) {
        return `"${s.replace(/"/g, '""')}"`;
      }
      return s;
    };
    const rows = state.filteredVendorInvoices.map((r) =>
      [
        r.receivingDate,
        r.invoiceDate,
        r.invoiceNo,
        r.vendorName,
        r.gstinNo,
        r.invoiceAmount,
        r.discountAmount,
        r.gstAmount,
        r.netAmount,
        r.gstType,
        buildVendorUrl(r.vendorName)
      ]
        .map(escapeCsv)
        .join(",")
    );
    const csvContent = [headers.join(","), ...rows].join("\r\n");
    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "vendor-gst-purchase-register.csv";
    a.click();
    URL.revokeObjectURL(url);
    showToast("Vendor GST Register CSV exported!");
  }

  function renderVendorsView(invoices) {
    if (!invoices.length) {
      return `<div class="empty-state"><h3>No matching vendor invoices found</h3><p>Try clearing search or vendor filter.</p></div>`;
    }

    const vendors = groupVendorsByName(invoices);
    const totalInvAmt = invoices.reduce((s, r) => s + Number(r.invoiceAmount || 0), 0);
    const totalDisc = invoices.reduce((s, r) => s + Number(r.discountAmount || 0), 0);
    const totalGst = invoices.reduce((s, r) => s + Number(r.gstAmount || 0), 0);
    const totalNet = invoices.reduce((s, r) => s + Number(r.netAmount || 0), 0);

    const headerControls = `
      <div class="table-controls" style="background:var(--surface);border:1px solid var(--border);border-radius:var(--radius-md);margin-bottom:16px;">
        <div style="font-size:0.86rem;font-weight:600;color:var(--text);">
          GST Purchase Register: <strong>${vendors.length} Vendors</strong> • <strong>${invoices.length} Invoices</strong>
          <span style="color:var(--text-subtle);font-weight:500;margin-left:8px;">
            (Inv: ${formatCurrency(totalInvAmt)} | Disc: ${formatCurrency(totalDisc)} | GST: ${formatCurrency(totalGst)} | Net: <strong style="color:var(--primary)">${formatCurrency(totalNet)}</strong>)
          </span>
        </div>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
          <div class="view-tabs">
            <button type="button" class="view-tab ${state.vendorSubView === "grouped" ? "active" : ""}" data-vendor-subview="grouped">By Vendor (${vendors.length})</button>
            <button type="button" class="view-tab ${state.vendorSubView === "invoices" ? "active" : ""}" data-vendor-subview="invoices">All Invoices (${invoices.length})</button>
          </div>
          <button type="button" class="btn btn-sm btn-secondary" id="exportVendorsCsvBtn">Export Vendors CSV</button>
        </div>
      </div>
    `;

    if (state.vendorSubView === "invoices") {
      return `
        ${headerControls}
        <div class="table-shell">
          <div class="table-scroll">
            <table class="ledger-table">
              <thead>
                <tr>
                  <th>Action</th>
                  <th>RecevingDate</th>
                  <th>InvoiceDate</th>
                  <th>InvoiceNo</th>
                  <th>VendorName</th>
                  <th>GSTINNo</th>
                  <th class="num">InvoiceAmount</th>
                  <th class="num">DiscountAmount</th>
                  <th class="num">GSTAmount</th>
                  <th class="num">NetAmount</th>
                  <th>GSTType</th>
                </tr>
              </thead>
              <tbody>
                ${invoices
                  .map(
                    (r) => `
                    <tr>
                      <td>
                        <button type="button" class="btn btn-xs btn-primary" data-open-vendor="${escapeHtml(r.vendorName)}">Vendor QR</button>
                      </td>
                      <td>${escapeHtml(r.receivingDate)}</td>
                      <td>${escapeHtml(r.invoiceDate)}</td>
                      <td><strong>${escapeHtml(r.invoiceNo)}</strong></td>
                      <td><strong>${escapeHtml(r.vendorName)}</strong></td>
                      <td><code>${escapeHtml(r.gstinNo)}</code></td>
                      <td class="num">${formatCurrency(r.invoiceAmount)}</td>
                      <td class="num">${formatCurrency(r.discountAmount)}</td>
                      <td class="num">${formatCurrency(r.gstAmount)}</td>
                      <td class="num"><strong>${formatCurrency(r.netAmount)}</strong></td>
                      <td><span class="badge badge-teal">${escapeHtml(r.gstType)}</span></td>
                    </tr>
                  `
                  )
                  .join("")}
              </tbody>
            </table>
          </div>
        </div>
      `;
    }

    return `
      ${headerControls}
      <div class="cards-grid">
        ${vendors
          .map((v) => {
            const vendorUrl = buildVendorUrl(v.vendorName);
            const qrSvg = buildQrSvg(vendorUrl, `QR for ${v.vendorName}`);
            return `
              <article class="stock-card">
                <div class="card-head">
                  <div class="card-visual" aria-hidden="true">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
                      <path d="M3 21h18M5 21V7l7-4 7 4v14"/>
                      <path d="M9 9h6M9 13h6M9 17h4"/>
                    </svg>
                  </div>
                  <div class="card-title-wrap">
                    <div class="card-badges">
                      <span class="badge badge-teal">${escapeHtml(v.gstType)}</span>
                      <span class="badge badge-green">${v.invoices.length} Invoice${v.invoices.length > 1 ? "s" : ""}</span>
                    </div>
                    <h3 class="card-title">${escapeHtml(v.vendorName)}</h3>
                    <div class="card-sub">GSTIN: <code>${escapeHtml(v.gstinNo)}</code></div>
                  </div>
                </div>

                <div class="card-pricing">
                  <div>
                    <div class="metric-label">Invoice Amt</div>
                    <div class="metric-val">${formatCurrency(v.totalInvoiceAmount)}</div>
                  </div>
                  <div>
                    <div class="metric-label">GST / Disc</div>
                    <div class="metric-val" style="font-size:0.84rem;">+${formatCurrency(v.totalGstAmount)} / -${formatCurrency(v.totalDiscountAmount)}</div>
                  </div>
                  <div>
                    <div class="metric-label">Net Total</div>
                    <div class="metric-val highlight">${formatCurrency(v.totalNetAmount)}</div>
                  </div>
                </div>

                <div class="card-specs">
                  <div class="spec-item" style="grid-column: 1 / -1">
                    <div class="spec-k">Invoices (${v.invoices.length})</div>
                    <div class="spec-v" style="white-space:normal;">
                      ${v.invoices.map((inv) => `${escapeHtml(inv.invoiceNo)} (${formatCurrency(inv.netAmount)})`).join(" • ")}
                    </div>
                  </div>
                </div>

                <div class="card-qr-strip">
                  <div class="qr-thumb-box" data-open-vendor="${escapeHtml(v.vendorName)}" title="Click to open vendor invoices &amp; QR">
                    <div class="qr-thumb">${qrSvg}</div>
                    <div class="qr-thumb-meta">
                      <strong>Vendor QR</strong>
                      Opens GST ledger
                    </div>
                  </div>
                  <div class="card-actions">
                    <button type="button" class="btn btn-sm btn-secondary" data-download-vendor-qr="${escapeHtml(v.vendorName)}">QR PNG</button>
                    <button type="button" class="btn btn-sm btn-primary" data-open-vendor="${escapeHtml(v.vendorName)}">Details</button>
                  </div>
                </div>
              </article>
            `;
          })
          .join("")}
      </div>
    `;
  }

  function openVendorModal(vendorName, shouldOpen = true) {
    const matchedInvoices = state.vendorInvoices.filter(
      (v) => v.vendorName.toLowerCase() === String(vendorName || "").toLowerCase()
    );
    if (!matchedInvoices.length) return;

    const canonicalName = matchedInvoices[0].vendorName;
    state.activeItemUid = null;
    state.activeVendorName = canonicalName;
    syncUrlParam(null, canonicalName);

    const vendorUrl = buildVendorUrl(canonicalName);
    const qrSvg = buildQrSvg(vendorUrl, `QR for ${canonicalName}`);
    const totalInv = matchedInvoices.reduce((s, r) => s + Number(r.invoiceAmount || 0), 0);
    const totalDisc = matchedInvoices.reduce((s, r) => s + Number(r.discountAmount || 0), 0);
    const totalGst = matchedInvoices.reduce((s, r) => s + Number(r.gstAmount || 0), 0);
    const totalNet = matchedInvoices.reduce((s, r) => s + Number(r.netAmount || 0), 0);

    document.getElementById("detailModalEyebrow").textContent =
      `GST Vendor Profile • ${matchedInvoices[0].gstType}`;
    document.getElementById("detailModalTitle").textContent = canonicalName;

    const body = document.getElementById("detailModalBody");
    body.innerHTML = `
      <div class="verified-strip">
        <div class="verified-strip-left">
          <span class="verified-icon" aria-hidden="true">&#10003;</span>
          <div>
            <strong>GSTIN: ${escapeHtml(matchedInvoices[0].gstinNo)}</strong>
            <span>${matchedInvoices.length} Purchase Invoice${matchedInvoices.length > 1 ? "s" : ""} • Net Total ${formatCurrency(totalNet)}</span>
          </div>
        </div>
        <div class="verified-strip-actions">
          <button type="button" class="btn btn-xs btn-primary" id="vendorModalBrowseBtn">All Vendors</button>
          <button type="button" class="btn btn-xs btn-secondary" id="modalViewAllBtn">Close</button>
        </div>
      </div>

      <div class="detail-layout">
        <div class="detail-panel">
          <div class="eval-summary-grid" style="margin-bottom:14px;">
            <div class="eval-stat" style="background:#fff;">
              <div class="kpi-label">Invoice Total</div>
              <div class="kpi-value" style="font-size:1.15rem;">${formatCurrency(totalInv)}</div>
            </div>
            <div class="eval-stat" style="background:#fff;">
              <div class="kpi-label">Discount / GST</div>
              <div class="kpi-value" style="font-size:1.05rem;">-${formatCurrency(totalDisc)} / +${formatCurrency(totalGst)}</div>
            </div>
            <div class="eval-stat" style="background:#fff;">
              <div class="kpi-label">Net Amount</div>
              <div class="kpi-value" style="color:var(--primary);font-size:1.15rem;">${formatCurrency(totalNet)}</div>
            </div>
          </div>

          <div class="eval-table-wrap" style="background:#fff;">
            <table class="ledger-table">
              <thead>
                <tr>
                  <th>InvoiceNo</th>
                  <th>InvoiceDate</th>
                  <th>RecevingDate</th>
                  <th class="num">InvAmt</th>
                  <th class="num">Disc</th>
                  <th class="num">GST</th>
                  <th class="num">NetAmt</th>
                </tr>
              </thead>
              <tbody>
                ${matchedInvoices
                  .map(
                    (inv) => `
                    <tr>
                      <td><strong>${escapeHtml(inv.invoiceNo)}</strong></td>
                      <td>${escapeHtml(inv.invoiceDate)}</td>
                      <td>${escapeHtml(inv.receivingDate)}</td>
                      <td class="num">${formatCurrency(inv.invoiceAmount)}</td>
                      <td class="num">${formatCurrency(inv.discountAmount)}</td>
                      <td class="num">${formatCurrency(inv.gstAmount)}</td>
                      <td class="num"><strong>${formatCurrency(inv.netAmount)}</strong></td>
                    </tr>
                  `
                  )
                  .join("")}
              </tbody>
            </table>
          </div>
        </div>

        <div class="detail-qr-card">
          <div style="font-weight:700;font-size:0.95rem;">Scan for Vendor GST Ledger</div>
          <div class="detail-qr-stage">${qrSvg}</div>
          <div class="url-pill">${escapeHtml(vendorUrl)}</div>
          <div class="modal-actions-row">
            <button type="button" class="btn btn-sm btn-primary" id="vendorDownloadQrBtn">Download QR PNG</button>
            <button type="button" class="btn btn-sm btn-secondary" id="vendorCopyLinkBtn">Copy Link</button>
          </div>
        </div>
      </div>
    `;

    document.getElementById("vendorModalBrowseBtn").addEventListener("click", () => {
      closeModal("detailModal");
      state.view = "vendors";
      document.querySelectorAll(".view-tab[data-view]").forEach((t) => {
        t.classList.toggle("active", t.dataset.view === "vendors");
      });
      renderCurrentView();
    });

    document.getElementById("modalViewAllBtn").addEventListener("click", () => {
      closeModal("detailModal");
    });

    document.getElementById("vendorDownloadQrBtn").addEventListener("click", () => {
      downloadQrPng(vendorUrl, `QR-VENDOR-${canonicalName.replace(/[^a-z0-9]+/gi, "-")}.png`, [
        canonicalName,
        `GSTIN: ${matchedInvoices[0].gstinNo} | ${matchedInvoices.length} Invoices`,
        `Net Purchase: ${formatCurrency(totalNet)}`
      ]);
    });

    document.getElementById("vendorCopyLinkBtn").addEventListener("click", () => {
      copyToClipboard(vendorUrl, "Vendor showcase link copied!");
    });

    if (shouldOpen) {
      openModal("detailModal");
    }
  }

  function renderCurrentView() {
    renderKPIs();
    const uniqueProducts = new Set(state.filteredItems.map((i) => i.itemId)).size;
    const uniqueVendors = new Set(state.filteredVendorInvoices.map((v) => v.vendorName)).size;
    const tabGrouped = document.getElementById("tabGroupedBtn");
    const tabVendors = document.getElementById("tabVendorsBtn");
    if (tabGrouped) tabGrouped.textContent = `By Product (${uniqueProducts})`;
    if (tabVendors) tabVendors.textContent = `Vendors & GST (${uniqueVendors})`;

    const resultsMeta = document.getElementById("resultsMeta");
    if (state.view === "vendors") {
      resultsMeta.textContent = `Showing ${uniqueVendors} vendors (${state.filteredVendorInvoices.length} of ${state.vendorInvoices.length} GST invoices)`;
    } else {
      resultsMeta.textContent = `Showing ${state.filteredItems.length} of ${state.items.length} batches`;
    }

    const container = document.getElementById("viewContainer");
    if (state.view === "cards") {
      container.innerHTML = renderCardsView(state.filteredItems);
    } else if (state.view === "grouped") {
      container.innerHTML = renderGroupedView(state.filteredItems);
    } else if (state.view === "table") {
      container.innerHTML = renderTableView(state.filteredItems);
    } else if (state.view === "vendors") {
      container.innerHTML = renderVendorsView(state.filteredVendorInvoices);
    } else if (state.view === "labels") {
      container.innerHTML = renderLabelsView(state.filteredItems);
    }

    hydrateLazyQrs(container, false);
  }

  function applyFiltersAndRender() {
    applyFilters();
    renderCurrentView();
    if (state.activeItemUid) {
      const item = state.items.find((i) => i.uid === state.activeItemUid);
      if (item) renderDetailModal(item, false);
    } else if (state.activeVendorName) {
      openVendorModal(state.activeVendorName, false);
    }
  }

  // ---------- Modals & Deep-Linking ----------

  function openModal(id) {
    document.getElementById(id).classList.remove("hidden");
    document.body.style.overflow = "hidden";
  }

  function closeModal(id) {
    document.getElementById(id).classList.add("hidden");
    const anyOpen = document.querySelectorAll(".modal-backdrop:not(.hidden)").length > 0;
    if (!anyOpen) {
      document.body.style.overflow = "";
    }
    if (id === "detailModal") {
      state.activeItemUid = null;
      state.activeVendorName = null;
      syncUrlParam(null, null);
    }
    if (id === "scannerModal") {
      stopCameraScanner();
    }
  }

  function syncUrlParam(uid, vendorName) {
    if (window.location.protocol !== "http:" && window.location.protocol !== "https:") return;
    const url = new URL(window.location.href);
    if (uid) {
      url.searchParams.set("item", uid);
      url.searchParams.delete("vendor");
    } else if (vendorName) {
      url.searchParams.set("vendor", vendorName);
      url.searchParams.delete("item");
    } else {
      url.searchParams.delete("item");
      url.searchParams.delete("vendor");
    }
    window.history.replaceState({}, "", url.toString());
  }

  function renderDetailModal(item, shouldOpen = true) {
    state.activeVendorName = null;
    state.activeItemUid = item.uid;
    syncUrlParam(item.uid, null);

    const itemUrl = buildItemUrl(item.uid);
    const qrSvg = buildQrSvg(itemUrl, `QR for ${item.itemName}`);
    const marginPerUnit = Number(item.mrp) - Number(item.rate);
    const purchaseCost = Number(item.availableQuantity) * Number(item.rate);

    document.getElementById("detailModalEyebrow").textContent =
      `${item.reportType} • ${item.roleName} • ${item.categoryName}`;
    document.getElementById("detailModalTitle").textContent = item.itemName;

    const body = document.getElementById("detailModalBody");
    body.innerHTML = `
      <div class="verified-strip">
        <div class="verified-strip-left">
          <span class="verified-icon" aria-hidden="true">&#10003;</span>
          <div>
            <strong>QR Verified • Dava / Stock Batch Details</strong>
            <span>Live showcase record from ${escapeHtml(item.reportType)} (${escapeHtml(item.roleName)})</span>
          </div>
        </div>
        <div class="verified-strip-actions">
          <button type="button" class="btn btn-xs btn-primary" id="modalScanAnotherBtn">Scan Another QR</button>
          <button type="button" class="btn btn-xs btn-secondary" id="modalViewAllBtn">All Stock</button>
        </div>
      </div>

      <div class="detail-layout">
        <div class="detail-panel">
          <div style="display:flex;align-items:center;gap:10px;margin-bottom:14px;flex-wrap:wrap;">
            <span class="badge badge-teal">${escapeHtml(normalizeSubCategory(item.subCategoryName))}</span>
            <span class="badge ${item.availableQuantity <= 5 ? "badge-amber" : "badge-green"}">Available Qty: ${item.availableQuantity}</span>
            <span class="badge badge-slate">Item ID: ${escapeHtml(item.itemId)}</span>
            <span class="badge badge-blue">Batch: ${escapeHtml(item.batchNo)}</span>
            <span class="badge badge-slate">Pack: ${item.packSize || 1} pc${(item.packSize || 1) > 1 ? "s" : ""}</span>
          </div>

          <div class="detail-kv-grid">
            <div class="detail-kv-item">
              <div class="spec-k">MRP / Piece (${item.packSize || 1}-Pc Pack: ${formatCurrency(item.packMrp ?? item.mrp)})</div>
              <div class="metric-val">${formatCurrency(item.mrp)}</div>
            </div>
            <div class="detail-kv-item">
              <div class="spec-k">Trade Rate / Piece (${item.packSize || 1}-Pc Pack: ${formatCurrency(item.packRate ?? item.rate)})</div>
              <div class="metric-val">${formatCurrency(item.rate)}</div>
            </div>
            <div class="detail-kv-item">
              <div class="spec-k">Total MRP Value (${item.availableQuantity} pcs)</div>
              <div class="metric-val highlight">${formatCurrency(item.mrpValue)}</div>
            </div>
            <div class="detail-kv-item">
              <div class="spec-k">Total Trade Cost / Margin per Pc</div>
              <div class="metric-val">${formatCurrency(purchaseCost)} <span style="font-size:0.75rem;color:var(--success)">(+${formatCurrency(marginPerUnit)}/pc)</span></div>
            </div>
            <div class="detail-kv-item">
              <div class="spec-k">Manufacturer</div>
              <div class="spec-v">${escapeHtml(item.manufacturerName || "—")}</div>
            </div>
            <div class="detail-kv-item">
              <div class="spec-k">Receiving No / Invoice No</div>
              <div class="spec-v">${item.receivingNo && item.receivingNo !== "0" ? "#" + escapeHtml(item.receivingNo) : "—"} • ${escapeHtml(item.invoiceNo || "—")}</div>
            </div>
            <div class="detail-kv-item">
              <div class="spec-k">Expiry Date</div>
              <div class="spec-v">${formatDateCell(item.expiryDate)}</div>
            </div>
            <div class="detail-kv-item">
              <div class="spec-k">Invoice / Receiving Date</div>
              <div class="spec-v">${formatDateCell(item.invoiceDate)} / ${formatDateCell(item.receivingDate)}</div>
            </div>
            <div class="detail-kv-item full">
              <div class="spec-k">Supplier / Vendor ${item.vendorId ? `(ID: ${escapeHtml(item.vendorId)})` : ""}</div>
              <div class="spec-v" style="white-space:normal;">${escapeHtml(item.vendorName || "Direct / Unassigned")}</div>
            </div>
            ${
              item.itemDescription
                ? `<div class="detail-kv-item full">
                    <div class="spec-k">Item Description</div>
                    <div class="spec-v" style="white-space:normal;">${escapeHtml(item.itemDescription)}</div>
                   </div>`
                : ""
            }
          </div>

          <form class="detail-edit-box" id="detailEditForm">
            <div style="font-size:0.8rem;font-weight:700;color:var(--text);">
              Adjust Pack Size / Dates / Description (Saved in browser)
            </div>
            <div class="edit-row">
              <div>
                <label class="field-label" for="editPackSize">PackSize (Divisor)</label>
                <select id="editPackSize" class="select" style="width:100%;padding:6px 8px;font-size:0.82rem;">
                  ${[1, 10, 15, 20, 30]
                    .map(
                      (n) =>
                        `<option value="${n}" ${(item.packSize || 1) === n ? "selected" : ""}>${n} pc${n > 1 ? "s" : ""} per pack</option>`
                    )
                    .join("")}
                </select>
              </div>
              <div>
                <label class="field-label" for="editExpiry">ExpiryDate</label>
                <input type="text" id="editExpiry" class="input" style="width:100%;padding:6px 8px;font-size:0.82rem;" value="${escapeHtml(item.expiryDate)}" />
              </div>
              <div>
                <label class="field-label" for="editInvDate">InvoiceDate</label>
                <input type="text" id="editInvDate" class="input" style="width:100%;padding:6px 8px;font-size:0.82rem;" value="${escapeHtml(item.invoiceDate)}" />
              </div>
            </div>
            <div style="display:flex;gap:8px;margin-top:10px;align-items:center;flex-wrap:wrap;">
              <input type="text" id="editRecvDate" class="input" style="width:130px;padding:6px 8px;font-size:0.82rem;" placeholder="ReceivingDate" value="${escapeHtml(item.receivingDate)}" />
              <input type="text" id="editDesc" class="input" style="flex:1;min-width:160px;padding:6px 8px;font-size:0.82rem;" placeholder="Optional Item Description" value="${escapeHtml(item.itemDescription)}" />
              <button type="submit" class="btn btn-sm btn-secondary">Save</button>
            </div>
          </form>
        </div>

        <div class="detail-qr-card">
          <div style="font-weight:700;font-size:0.95rem;">Scan to Open This Dava / Batch</div>
          <div class="detail-qr-stage">${qrSvg}</div>
          <div class="url-pill">${escapeHtml(itemUrl)}</div>
          <div class="modal-actions-row">
            <button type="button" class="btn btn-sm btn-primary" id="modalDownloadQrBtn">Download QR PNG</button>
            <button type="button" class="btn btn-sm btn-secondary" id="modalCopyLinkBtn">Copy Link</button>
            <button type="button" class="btn btn-sm btn-secondary" id="modalShareBtn">Share</button>
          </div>
          <p class="muted-text" style="font-size:0.76rem;">
            Scanning this QR code opens this exact medicine showcase page on <strong>${escapeHtml(getActiveBaseUrl())}</strong>.
          </p>
        </div>
      </div>
    `;

    document.getElementById("modalScanAnotherBtn").addEventListener("click", () => {
      closeModal("detailModal");
      document.getElementById("scannerResultBanner").classList.add("hidden");
      openModal("scannerModal");
      startCameraScanner();
    });

    document.getElementById("modalViewAllBtn").addEventListener("click", () => {
      closeModal("detailModal");
    });

    document.getElementById("modalDownloadQrBtn").addEventListener("click", () => {
      downloadQrPng(itemUrl, `QR-${item.itemId}-${item.batchNo}.png`, [
        item.itemName,
        `ID: ${item.itemId} | Batch: ${item.batchNo} | Qty: ${item.availableQuantity}`,
        `MRP: ${formatCurrency(item.mrp)} | Vendor: ${item.vendorName || "Direct"}`
      ]);
    });

    document.getElementById("modalCopyLinkBtn").addEventListener("click", () => {
      copyToClipboard(itemUrl, "Item showcase link copied!");
    });

    document.getElementById("modalShareBtn").addEventListener("click", () => {
      const shareText = `${item.itemName} (Batch: ${item.batchNo}, Qty: ${item.availableQuantity}, MRP: ${formatCurrency(item.mrp)})`;
      if (navigator.share) {
        navigator.share({ title: item.itemName, text: shareText, url: itemUrl }).catch(() => {});
      } else {
        window.open(`https://wa.me/?text=${encodeURIComponent(shareText + "\n" + itemUrl)}`, "_blank", "noopener");
      }
    });

    document.getElementById("detailEditForm").addEventListener("submit", (e) => {
      e.preventDefault();
      saveItemEdit(item.uid, {
        packSize: Number(document.getElementById("editPackSize").value) || item.packSize || 1,
        expiryDate: document.getElementById("editExpiry").value.trim() || item.expiryDate,
        invoiceDate: document.getElementById("editInvDate").value.trim(),
        receivingDate: document.getElementById("editRecvDate").value.trim(),
        itemDescription: document.getElementById("editDesc").value.trim()
      });
      showToast("Batch details & pack size updated locally");
    });

    if (shouldOpen) {
      openModal("detailModal");
    }
  }

  function openMasterQrModal() {
    const base = getActiveBaseUrl();
    document.getElementById("masterQrStage").innerHTML = buildQrSvg(base, "Medical Stock Report QR");
    document.getElementById("masterQrUrlText").textContent = base;
    openModal("masterQrModal");
  }

  // ---------- QR Resolution & Built-in Scanner ----------

  function resolveScannedPayload(rawText) {
    const text = String(rawText || "").trim();
    if (!text) return null;

    // 1. Check URL query parameters ?item=... or ?vendor=...
    try {
      const parsed = new URL(text);
      const qUid = parsed.searchParams.get("item");
      if (qUid) {
        const found = findItemByUidOrAlias(qUid);
        if (found) return { type: "item", item: found };
      }
      const qVendor = parsed.searchParams.get("vendor");
      if (qVendor) {
        const vMatch = state.vendorInvoices.find(
          (v) => v.vendorName.toLowerCase() === qVendor.toLowerCase()
        );
        if (vMatch) return { type: "vendor", vendorName: vMatch.vendorName };
      }
      if (parsed.hash && parsed.hash.includes("item=")) {
        const hashUid = new URLSearchParams(parsed.hash.replace(/^#/, "")).get("item");
        const found = findItemByUidOrAlias(hashUid);
        if (found) return { type: "item", item: found };
      }
      if (parsed.pathname === "/" || parsed.pathname.endsWith("index.html")) {
        return { type: "home", url: text };
      }
    } catch {
      // Not a full URL; check query or direct code match below
    }

    const matchQuery = text.match(/item=([^&\s]+)/i);
    if (matchQuery) {
      const uid = decodeURIComponent(matchQuery[1]);
      const found = findItemByUidOrAlias(uid);
      if (found) return { type: "item", item: found };
    }

    const matchVendorQuery = text.match(/vendor=([^&\s]+)/i);
    if (matchVendorQuery) {
      const vName = decodeURIComponent(matchVendorQuery[1]);
      const vMatch = state.vendorInvoices.find(
        (v) => v.vendorName.toLowerCase() === vName.toLowerCase()
      );
      if (vMatch) return { type: "vendor", vendorName: vMatch.vendorName };
    }

    // 2. Direct & partial match on stock items
    const lower = text.toLowerCase();
    const direct =
      state.items.find((i) => i.uid.toLowerCase() === lower) ||
      state.items.find((i) => i.batchNo.toLowerCase() === lower) ||
      state.items.find((i) => i.itemId.toLowerCase() === lower) ||
      state.items.find((i) => i.invoiceNo.toLowerCase() === lower) ||
      state.items.find((i) => i.itemName.toLowerCase() === lower) ||
      state.items.find((i) => i.itemName.toLowerCase().includes(lower) || i.batchNo.toLowerCase().includes(lower));

    if (direct) return { type: "item", item: direct };

    // 3. Direct & partial match on GST vendors / GSTIN / GST invoices
    const vendorMatch =
      state.vendorInvoices.find((v) => v.invoiceNo.toLowerCase() === lower) ||
      state.vendorInvoices.find((v) => v.gstinNo.toLowerCase() === lower) ||
      state.vendorInvoices.find((v) => v.vendorName.toLowerCase() === lower) ||
      state.vendorInvoices.find(
        (v) => v.vendorName.toLowerCase().includes(lower) || v.gstinNo.toLowerCase().includes(lower)
      );

    if (vendorMatch) return { type: "vendor", vendorName: vendorMatch.vendorName };

    return null;
  }

  function handleDecodedQr(rawText) {
    const resultEl = document.getElementById("scannerResultBanner");
    const resolved = resolveScannedPayload(rawText);

    if (resolved && resolved.type === "item") {
      resultEl.className = "scanner-result";
      resultEl.textContent = `Matched: ${resolved.item.itemName} (Batch ${resolved.item.batchNo}) — Opening...`;
      resultEl.classList.remove("hidden");
      setTimeout(() => {
        closeModal("scannerModal");
        renderDetailModal(resolved.item, true);
      }, 300);
      return;
    }

    if (resolved && resolved.type === "vendor") {
      resultEl.className = "scanner-result";
      resultEl.textContent = `Matched Vendor: ${resolved.vendorName} — Opening GST Ledger...`;
      resultEl.classList.remove("hidden");
      setTimeout(() => {
        closeModal("scannerModal");
        openVendorModal(resolved.vendorName, true);
      }, 300);
      return;
    }

    if (resolved && resolved.type === "home") {
      resultEl.className = "scanner-result";
      resultEl.textContent = "Matched Main Medical Stock Showcase QR!";
      resultEl.classList.remove("hidden");
      setTimeout(() => closeModal("scannerModal"), 700);
      return;
    }

    resultEl.className = "scanner-result error";
    resultEl.textContent = `Decoded "${rawText}", but no matching medicine/vendor was found.`;
    resultEl.classList.remove("hidden");
  }

  async function startCameraScanner() {
    const video = document.getElementById("scannerVideo");
    const canvas = document.getElementById("scannerCanvas");
    const placeholder = document.getElementById("scannerPlaceholder");
    const statusMsg = document.getElementById("scannerStatusMsg");

    stopCameraScanner();

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      placeholder.classList.remove("hidden");
      statusMsg.textContent = "Camera API requires HTTPS or localhost. You can still upload a QR image below!";
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" } }
      });
      state.scannerStream = stream;
      video.srcObject = stream;
      await video.play();
      placeholder.classList.add("hidden");

      let nativeDetector = null;
      if ("BarcodeDetector" in window) {
        try {
          nativeDetector = new window.BarcodeDetector({
            formats: ["qr_code", "code_128", "code_39", "ean_13", "ean_8", "upc_a"]
          });
        } catch {
          nativeDetector = null;
        }
      }

      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      let detectingNative = false;

      const tick = () => {
        if (!state.scannerStream) return;
        if (video.readyState === video.HAVE_ENOUGH_DATA) {
          if (nativeDetector && !detectingNative) {
            detectingNative = true;
            nativeDetector
              .detect(video)
              .then((codes) => {
                detectingNative = false;
                if (!state.scannerStream) return;
                if (codes && codes.length > 0 && codes[0].rawValue) {
                  stopCameraScanner();
                  handleDecodedQr(codes[0].rawValue);
                }
              })
              .catch(() => {
                detectingNative = false;
                nativeDetector = null;
              });
          }

          canvas.width = video.videoWidth;
          canvas.height = video.videoHeight;
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
          const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
          if (typeof window.jsQR === "function") {
            const code = window.jsQR(imageData.data, imageData.width, imageData.height);
            if (code && code.data) {
              stopCameraScanner();
              handleDecodedQr(code.data);
              return;
            }
          }
        }
        state.scannerRafId = requestAnimationFrame(tick);
      };
      state.scannerRafId = requestAnimationFrame(tick);
    } catch {
      placeholder.classList.remove("hidden");
      statusMsg.textContent = "Camera access denied or no webcam detected. Use 'Upload QR Image' or enter ID/Batch below.";
    }
  }

  function stopCameraScanner() {
    if (state.scannerRafId) {
      cancelAnimationFrame(state.scannerRafId);
      state.scannerRafId = null;
    }
    if (state.scannerStream) {
      state.scannerStream.getTracks().forEach((t) => t.stop());
      state.scannerStream = null;
    }
    const video = document.getElementById("scannerVideo");
    if (video) video.srcObject = null;
  }

  function decodeQrImageFile(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement("canvas");
        canvas.width = img.width;
        canvas.height = img.height;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0);
        const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        if (typeof window.jsQR !== "function") {
          showToast("QR decoder unavailable");
          return;
        }
        const code = window.jsQR(imageData.data, imageData.width, imageData.height);
        if (code && code.data) {
          handleDecodedQr(code.data);
        } else {
          const resultEl = document.getElementById("scannerResultBanner");
          resultEl.className = "scanner-result error";
          resultEl.textContent = "Could not detect a valid QR code in that image.";
          resultEl.classList.remove("hidden");
        }
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  }

  // ---------- CSV Export ----------

  function exportConsolidatedCsv() {
    const headers = [
      "ReportType",
      "VendorId",
      "ItemId",
      "ItemName",
      "BatchNo",
      "AvailableQuantity",
      "MRP_PerPc",
      "Rate_PerPc",
      "MRPValue_PerPc",
      "PackSize",
      "PackMRP",
      "PackRate",
      "ExpiryDate",
      "CategoryName",
      "SubCategoryName",
      "ManufacturerName",
      "ItemDiscription",
      "RecevingNo",
      "InvoiceNo",
      "VendorName",
      "InvoiceDate",
      "ReceivingDate",
      "RoleName",
      "QRShowcaseURL"
    ];

    const escapeCsv = (val) => {
      const s = String(val ?? "");
      if (s.includes(",") || s.includes('"') || s.includes("\n")) {
        return `"${s.replace(/"/g, '""')}"`;
      }
      return s;
    };

    const rows = state.filteredItems.map((i) =>
      [
        i.reportType,
        i.vendorId,
        i.itemId,
        i.itemName,
        i.batchNo,
        i.availableQuantity,
        i.mrp,
        i.rate,
        i.mrpValue,
        i.packSize || 1,
        i.packMrp ?? i.mrp,
        i.packRate ?? i.rate,
        i.expiryDate,
        i.categoryName,
        i.subCategoryName,
        i.manufacturerName,
        i.itemDescription,
        i.receivingNo,
        i.invoiceNo,
        i.vendorName,
        i.invoiceDate,
        i.receivingDate,
        i.roleName,
        buildItemUrl(i.uid)
      ]
        .map(escapeCsv)
        .join(",")
    );

    const csvContent = [headers.join(","), ...rows].join("\r\n");
    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "consolidated-medical-stock-report.csv";
    a.click();
    URL.revokeObjectURL(url);
    showToast("Per-piece Stock Report CSV exported!");
  }

  // ---------- Deep-Link On Startup ----------

  function checkInitialDeepLink() {
    const params = new URLSearchParams(window.location.search);
    const uid = params.get("item");
    if (uid) {
      const found = findItemByUidOrAlias(uid);
      if (found) {
        renderDetailModal(found, true);
        return;
      }
    }
    const vendorParam = params.get("vendor");
    if (vendorParam) {
      const vMatch = state.vendorInvoices.find(
        (v) => v.vendorName.toLowerCase() === vendorParam.toLowerCase()
      );
      if (vMatch) {
        openVendorModal(vMatch.vendorName, true);
        return;
      }
    }
    if (params.get("scan") === "1") {
      document.getElementById("scannerResultBanner").classList.add("hidden");
      openModal("scannerModal");
      startCameraScanner();
      return;
    }
    if (window.location.hash && window.location.hash.includes("item=")) {
      const hashUid = new URLSearchParams(window.location.hash.replace(/^#/, "")).get("item");
      const found = findItemByUidOrAlias(hashUid);
      if (found) {
        renderDetailModal(found, true);
      }
    }
  }

  // ---------- Event Wiring ----------

  function bindEvents() {
    document.getElementById("kpiGrid").addEventListener("click", (e) => {
      const card = e.target.closest("[data-eval]");
      if (card) {
        openEvaluationModal(card.dataset.eval);
      }
    });

    document.getElementById("evalModalBody").addEventListener("click", (e) => {
      const itemRow = e.target.closest("[data-eval-open-item]");
      if (itemRow) {
        const item = findItemByUidOrAlias(itemRow.dataset.evalOpenItem);
        if (item) {
          closeModal("evalModal");
          renderDetailModal(item, true);
        }
        return;
      }

      const vendorRow = e.target.closest("[data-eval-open-vendor]");
      if (vendorRow) {
        closeModal("evalModal");
        openVendorModal(vendorRow.dataset.evalOpenVendor, true);
        return;
      }

      if (e.target.id === "evalOpenVendorsTabBtn") {
        closeModal("evalModal");
        state.view = "vendors";
        document.querySelectorAll(".view-tab[data-view]").forEach((t) => {
          t.classList.toggle("active", t.dataset.view === "vendors");
        });
        renderCurrentView();
      }
    });

    document.getElementById("brandHome").addEventListener("click", () => {
      state.view = "cards";
      state.search = "";
      state.subCategory = "all";
      state.vendorId = "all";
      state.pageLimits = { ...DEFAULT_PAGE_LIMITS };
      document.getElementById("searchInput").value = "";
      document.getElementById("vendorFilter").value = "all";
      document.querySelectorAll(".view-tab[data-view]").forEach((t) => {
        t.classList.toggle("active", t.dataset.view === "cards");
      });
      populateFilterControls();
      applyFiltersAndRender();
    });

    document.getElementById("searchInput").addEventListener("input", (e) => {
      state.search = e.target.value;
      state.pageLimits = { ...DEFAULT_PAGE_LIMITS };
      applyFiltersAndRender();
    });

    document.getElementById("vendorFilter").addEventListener("change", (e) => {
      state.vendorId = e.target.value;
      state.pageLimits = { ...DEFAULT_PAGE_LIMITS };
      if (state.vendorId.startsWith("gst:") && state.view !== "vendors") {
        state.view = "vendors";
        document.querySelectorAll(".view-tab[data-view]").forEach((t) => {
          t.classList.toggle("active", t.dataset.view === "vendors");
        });
      }
      applyFiltersAndRender();
    });

    document.getElementById("sortSelect").addEventListener("change", (e) => {
      state.sort = e.target.value;
      applyFiltersAndRender();
    });

    document.getElementById("categoryChips").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-subcat]");
      if (!btn) return;
      state.subCategory = btn.dataset.subcat;
      state.pageLimits = { ...DEFAULT_PAGE_LIMITS };
      document.querySelectorAll("#categoryChips .chip").forEach((c) => {
        c.classList.toggle("active", c.dataset.subcat === state.subCategory);
      });
      applyFiltersAndRender();
    });

    document.querySelectorAll(".view-tab[data-view]").forEach((tab) => {
      tab.addEventListener("click", () => {
        state.view = tab.dataset.view;
        document.querySelectorAll(".view-tab[data-view]").forEach((t) => {
          const active = t === tab;
          t.classList.toggle("active", active);
          t.setAttribute("aria-selected", active ? "true" : "false");
        });
        renderCurrentView();
      });
    });

    function printAllCurrentLabels() {
      state.view = "labels";
      state.pageLimits.labels = Math.max(state.filteredItems.length, DEFAULT_PAGE_LIMITS.labels);
      document.querySelectorAll(".view-tab[data-view]").forEach((t) => {
        t.classList.toggle("active", t.dataset.view === "labels");
      });
      renderCurrentView();
      hydrateLazyQrs(document.getElementById("viewContainer"), true);
      setTimeout(() => window.print(), 150);
    }

    document.getElementById("printStickersQuickBtn").addEventListener("click", printAllCurrentLabels);

    document.getElementById("viewContainer").addEventListener("click", (e) => {
      const showMoreBtn = e.target.closest("[data-show-more]");
      if (showMoreBtn) {
        const key = showMoreBtn.dataset.showMore;
        const step = Number(showMoreBtn.dataset.step) || 36;
        state.pageLimits[key] = (state.pageLimits[key] || step) + step;
        renderCurrentView();
        return;
      }

      const showAllBtn = e.target.closest("[data-show-all]");
      if (showAllBtn) {
        const key = showAllBtn.dataset.showAll;
        state.pageLimits[key] = Number.MAX_SAFE_INTEGER;
        renderCurrentView();
        return;
      }

      const openEl = e.target.closest("[data-open-item]");
      if (openEl) {
        const item = state.items.find((i) => i.uid === openEl.dataset.openItem);
        if (item) renderDetailModal(item, true);
        return;
      }

      const openVendorEl = e.target.closest("[data-open-vendor]");
      if (openVendorEl) {
        openVendorModal(openVendorEl.dataset.openVendor, true);
        return;
      }

      const dlVendorQr = e.target.closest("[data-download-vendor-qr]");
      if (dlVendorQr) {
        const vName = dlVendorQr.dataset.downloadVendorQr;
        const vInvoices = state.vendorInvoices.filter((v) => v.vendorName === vName);
        const totalNet = vInvoices.reduce((s, r) => s + Number(r.netAmount || 0), 0);
        downloadQrPng(buildVendorUrl(vName), `QR-VENDOR-${vName.replace(/[^a-z0-9]+/gi, "-")}.png`, [
          vName,
          `GSTIN: ${vInvoices[0]?.gstinNo || ""} | ${vInvoices.length} Invoices`,
          `Net Purchase: ${formatCurrency(totalNet)}`
        ]);
        return;
      }

      const vendorSubBtn = e.target.closest("[data-vendor-subview]");
      if (vendorSubBtn) {
        state.vendorSubView = vendorSubBtn.dataset.vendorSubview;
        renderCurrentView();
        return;
      }

      if (e.target.id === "exportVendorsCsvBtn") {
        exportVendorsCsv();
        return;
      }

      const dlEl = e.target.closest("[data-download-qr]");
      if (dlEl) {
        const item = state.items.find((i) => i.uid === dlEl.dataset.downloadQr);
        if (item) {
          downloadQrPng(buildItemUrl(item.uid), `QR-${item.itemId}-${item.batchNo}.png`, [
            item.itemName,
            `ID: ${item.itemId} | Batch: ${item.batchNo} | Qty: ${item.availableQuantity}`,
            `MRP: ${formatCurrency(item.mrp)} | Vendor: ${item.vendorName || "Direct"}`
          ]);
        }
        return;
      }

      const presetBtn = e.target.closest("[data-preset]");
      if (presetBtn) {
        state.tablePreset = presetBtn.dataset.preset;
        renderCurrentView();
        return;
      }

      if (e.target.id === "triggerPrintBtn") {
        printAllCurrentLabels();
      }
    });

    // Topbar & QR Hub actions
    document.getElementById("openMasterQrBtn").addEventListener("click", openMasterQrModal);
    document.getElementById("downloadMasterQrBtn").addEventListener("click", () => {
      downloadQrPng(getActiveBaseUrl(), "MediVault-Stock-Report-QR.png", [
        "MediVault Medical Stock Report",
        "Pharmacy Inventory Showcase",
        `Scan to browse all ${state.items.length} stock batches`
      ]);
    });
    document.getElementById("copyMasterQrUrlBtn").addEventListener("click", () => {
      copyToClipboard(getActiveBaseUrl(), "Report URL copied!");
    });

    document.getElementById("exportCsvBtn").addEventListener("click", exportConsolidatedCsv);
    document.getElementById("resetEditsBtn").addEventListener("click", resetAllEdits);

    // QR Base URL Config
    document.getElementById("toggleUrlConfigBtn").addEventListener("click", () => {
      document.getElementById("qrConfigPanel").classList.toggle("hidden");
    });

    document.getElementById("copyHomeLinkBtn").addEventListener("click", () => {
      copyToClipboard(getActiveBaseUrl(), "Showcase URL copied!");
    });

    document.getElementById("qrConfigForm").addEventListener("submit", (e) => {
      e.preventDefault();
      const val = normalizeBaseUrl(document.getElementById("customBaseUrlInput").value);
      state.customBaseUrl = val;
      if (val) {
        localStorage.setItem(STORAGE_BASE_URL_KEY, val);
        showToast("Custom QR Base URL applied to all QR codes");
      } else {
        localStorage.removeItem(STORAGE_BASE_URL_KEY);
        showToast("Switched to auto-detected URL");
      }
      updateQrBanner();
      renderCurrentView();
    });

    document.getElementById("resetBaseUrlBtn").addEventListener("click", () => {
      state.customBaseUrl = "";
      localStorage.removeItem(STORAGE_BASE_URL_KEY);
      document.getElementById("customBaseUrlInput").value = "";
      updateQrBanner();
      renderCurrentView();
      showToast("QR Base URL reset to auto-detect");
    });

    // Scanner Modal
    document.getElementById("openScannerBtn").addEventListener("click", () => {
      document.getElementById("scannerResultBanner").classList.add("hidden");
      openModal("scannerModal");
      startCameraScanner();
    });

    document.getElementById("startCameraBtn").addEventListener("click", startCameraScanner);

    document.getElementById("qrImageUpload").addEventListener("change", (e) => {
      if (e.target.files && e.target.files[0]) {
        decodeQrImageFile(e.target.files[0]);
        e.target.value = "";
      }
    });

    document.getElementById("manualLookupBtn").addEventListener("click", () => {
      const val = document.getElementById("manualScanInput").value;
      handleDecodedQr(val);
    });

    document.getElementById("manualScanInput").addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        handleDecodedQr(e.target.value);
      }
    });

    // Modal closing
    document.querySelectorAll("[data-close-modal]").forEach((btn) => {
      btn.addEventListener("click", () => closeModal(btn.dataset.closeModal));
    });

    document.querySelectorAll(".modal-backdrop").forEach((backdrop) => {
      backdrop.addEventListener("click", (e) => {
        if (e.target === backdrop) {
          closeModal(backdrop.id);
        }
      });
    });

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        document.querySelectorAll(".modal-backdrop:not(.hidden)").forEach((m) => closeModal(m.id));
      }
    });
  }

  // ---------- Boot ----------

  function init() {
    loadStockData();
    populateFilterControls();
    bindEvents();
    applyFiltersAndRender();
    updateQrBanner();
    detectNetworkInfo();
    checkInitialDeepLink();
  }

  init();
})();
