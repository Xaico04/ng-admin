import { initializeApp } from "https://www.gstatic.com/firebasejs/10.13.0/firebase-app.js";
import {
  getAuth, onAuthStateChanged, createUserWithEmailAndPassword,
  signInWithEmailAndPassword, signOut, updateProfile, sendPasswordResetEmail
} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-auth.js";
import {
  getFirestore, collection, query, orderBy, where, onSnapshot,
  addDoc, setDoc, doc, serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-firestore.js";
import { firebaseConfig } from "./firebase-config.js";

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

let products = [];
let activeCategory = "todos";
let cart = JSON.parse(sessionStorage.getItem("fg-cart") || "[]") || []; // in-memory per tab, resets on close — no persistent tracking
let currentUser = null;
let myOrders = [];
let unsubscribeOrders = null;
let unsubscribeProfile = null;
let customerProfile = null; // { name, email, whatsapp, address }
let deliveryMode = null; // "entrega" | "retirada", escolhido no checkout
let storeSettings = { address: "", mapsLink: "", whatsapp: "" };

const STATUS_LABELS = {
  pendente: "Pendente",
  em_rota: "Em rota de entrega",
  pronto_retirada: "Pronto p/ retirada",
  recebido: "Recebido"
};

onSnapshot(doc(db, "settings", "store"), (snap) => {
  if (snap.exists()) storeSettings = { address: "", mapsLink: "", whatsapp: "", ...snap.data() };
  renderAccount();
}, () => {});

const CATEGORY_LABELS = {
  tenis: "Tênis",
  camisas: "Camisas de Times",
  dryfit: "Dry Fit"
};

function formatBRL(v) {
  return "R$ " + Number(v).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function escapeHtml(str) {
  const d = document.createElement("div");
  d.innerText = str || "";
  return d.innerHTML;
}

// ---------- LOAD PRODUCTS (real-time) ----------
const productsRef = query(collection(db, "products"), orderBy("createdAt", "desc"));
onSnapshot(productsRef, (snap) => {
  products = snap.docs.map(d => ({ id: d.id, ...d.data() }));
  renderProducts();
}, (err) => {
  document.getElementById("productGrid").innerHTML =
    `<div class="empty"><p>Não foi possível carregar o catálogo agora. Verifique a configuração do Firebase em firebase-config.js.</p></div>`;
  console.error(err);
});

function renderProducts() {
  const grid = document.getElementById("productGrid");
  const visible = products.filter(p => !p.activeUntil || p.activeUntil > Date.now());
  const list = activeCategory === "todos" ? visible : visible.filter(p => (p.platform || p.category) === activeCategory);

  if (list.length === 0) {
    grid.innerHTML = `<div class="empty"><p>Nenhum produto nesta categoria ainda. Volte em breve.</p></div>`;
    return;
  }

  grid.innerHTML = list.map(p => {
    const fotos = (p.photos && p.photos.length) ? p.photos : (p.imageUrl ? [p.imageUrl] : []);
    const thumbs = fotos.length > 1 ? `<div class="thumbs">${fotos.map((f, i) => `<img src="${f}" alt="Foto ${i + 1}" class="${i === 0 ? "on" : ""}" onclick="trocaFoto(this)">`).join("")}</div>` : "";
    return `
    <div class="card">
      <div class="imgwrap">
        ${fotos[0] ? `<img class="main-img" src="${fotos[0]}" alt="${escapeHtml(p.name)}" loading="lazy">` : `<span class="ph">SEM IMAGEM</span>`}
      </div>
      ${thumbs}
      <div class="body">
        <span class="cat-tag">${escapeHtml(p.platform || CATEGORY_LABELS[p.category] || "")}</span>
        <div class="name">${escapeHtml(p.name)}</div>
        <div class="desc">${p.description ? escapeHtml(p.description) : ""}</div>
        <div class="row">
          <div><div class="price">${formatBRL(p.price)}</div><div class="price-note">no Pix</div></div>
          <button class="add-btn" onclick="addToCart('${p.id}')">Adicionar</button>
        </div>
      </div>
    </div>`;
  }).join("");
}

window.trocaFoto = function (img) {
  const card = img.closest(".card");
  card.querySelector(".main-img").src = img.src;
  card.querySelectorAll(".thumbs img").forEach(i => i.classList.remove("on"));
  img.classList.add("on");
};

// ---------- REGISTRO DE ACESSOS (1 por sessão) ----------
if (!sessionStorage.getItem("ng-visit")) {
  sessionStorage.setItem("ng-visit", "1");
  addDoc(collection(db, "visits"), { dia: new Date().toISOString().slice(0, 10), ts: serverTimestamp(), pagina: "home" }).catch(() => {});
}

// ---------- TABS ----------
document.querySelectorAll(".tab-btn").forEach(btn => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab-btn").forEach(b => b.classList.remove("active"));
    btn.classList.add("active");
    activeCategory = btn.dataset.category;
    renderProducts();
  });
});

// ---------- CART ----------
function saveCart() {
  sessionStorage.setItem("fg-cart", JSON.stringify(cart));
  renderCart();
}
window.addToCart = function (id) {
  const product = products.find(p => p.id === id);
  if (!product) return;
  const existing = cart.find(c => c.id === id);
  if (existing) existing.qty += 1;
  else cart.push({ id, name: product.name, price: product.price, image: product.imageUrl, qty: 1 });
  saveCart();
  openCart();
};
window.changeQty = function (id, delta) {
  const item = cart.find(c => c.id === id);
  if (!item) return;
  item.qty += delta;
  if (item.qty <= 0) cart = cart.filter(c => c.id !== id);
  saveCart();
};
window.removeItem = function (id) {
  cart = cart.filter(c => c.id !== id);
  saveCart();
};

function cartTotal() {
  return cart.reduce((sum, i) => sum + i.price * i.qty, 0);
}
function cartCount() {
  return cart.reduce((sum, i) => sum + i.qty, 0);
}

function renderCart() {
  document.getElementById("cartCount").textContent = cartCount();
  const itemsEl = document.getElementById("cartItems");
  if (cart.length === 0) {
    itemsEl.innerHTML = `<div class="cart-empty">Sua sacola está vazia.</div>`;
  } else {
    itemsEl.innerHTML = cart.map(i => `
      <div class="cart-item">
        ${i.image ? `<img src="${i.image}" alt="${escapeHtml(i.name)}">` : `<div style="width:64px;height:64px;background:var(--panel-2)"></div>`}
        <div class="info">
          <div class="name">${escapeHtml(i.name)}</div>
          <div class="price">${formatBRL(i.price)}</div>
          <div class="qty-row">
            <button class="qty-btn" onclick="changeQty('${i.id}',-1)">−</button>
            <span class="mono">${i.qty}</span>
            <button class="qty-btn" onclick="changeQty('${i.id}',1)">+</button>
            <span class="remove-link" onclick="removeItem('${i.id}')">remover</span>
          </div>
        </div>
      </div>
    `).join("");
  }
  document.getElementById("cartTotalVal").textContent = formatBRL(cartTotal());
  document.getElementById("checkoutBtn").disabled = cart.length === 0;
  document.getElementById("cartLoginHint").style.display = currentUser ? "none" : "block";
}

function openCart() {
  document.getElementById("cartDrawer").classList.add("open");
  document.getElementById("drawerOverlay").classList.add("open");
}
function closeCart() {
  document.getElementById("cartDrawer").classList.remove("open");
  document.getElementById("drawerOverlay").classList.remove("open");
}
document.getElementById("cartToggle").addEventListener("click", openCart);
document.getElementById("cartClose").addEventListener("click", closeCart);
document.getElementById("drawerOverlay").addEventListener("click", closeCart);

// ---------- AUTH ----------
let authMode = "login"; // or "signup"

function openAuth() {
  document.getElementById("authModal").classList.add("open");
}
function closeAuth() {
  document.getElementById("authModal").classList.remove("open");
  document.getElementById("authError").style.display = "none";
  document.getElementById("authForm").reset();
  setPasswordVisible(false);
}
document.getElementById("closeAuth").addEventListener("click", closeAuth);
document.getElementById("authModal").addEventListener("click", (e) => {
  if (e.target.id === "authModal") closeAuth();
});
document.getElementById("authToggleMode").addEventListener("click", () => {
  authMode = authMode === "login" ? "signup" : "login";
  document.getElementById("authTitle").textContent = authMode === "login" ? "Entrar" : "Criar Conta";
  document.getElementById("authSubmit").textContent = authMode === "login" ? "Entrar" : "Criar conta";
  document.getElementById("authToggleMode").textContent = authMode === "login"
    ? "Não tenho conta — quero me cadastrar"
    : "Já tenho conta — quero entrar";
  document.getElementById("authNameField").style.display = authMode === "signup" ? "block" : "none";
  document.getElementById("authWhatsappField").style.display = authMode === "signup" ? "block" : "none";
  document.getElementById("authAddressFields").style.display = authMode === "signup" ? "block" : "none";
  document.getElementById("authForgot").style.display = authMode === "login" ? "inline-block" : "none";
  document.getElementById("authError").style.display = "none";
});

// Mostrar / ocultar senha (vale para entrar e para criar conta: é o mesmo campo)
function setPasswordVisible(visible) {
  const input = document.getElementById("authPassword");
  const btn = document.getElementById("authTogglePassword");
  input.type = visible ? "text" : "password";
  btn.textContent = visible ? "Ocultar" : "Mostrar";
  btn.setAttribute("aria-label", visible ? "Ocultar senha" : "Mostrar senha");
  btn.setAttribute("aria-pressed", String(visible));
}
document.getElementById("authTogglePassword").addEventListener("click", () => {
  setPasswordVisible(document.getElementById("authPassword").type === "password");
});

// WhatsApp: aceita só números (DDD + número, 11 dígitos)
document.getElementById("authWhatsapp").addEventListener("input", (e) => {
  e.target.value = e.target.value.replace(/\D/g, "").slice(0, 11);
});
function isValidBrazilianMobile(digits) {
  // DDD (11–99) + 9 + 8 dígitos
  return /^[1-9][1-9]9\d{8}$/.test(digits);
}

// Mensagem no modal: erro (vermelho) ou aviso (dourado)
function showAuthMessage(text, isError = true) {
  const el = document.getElementById("authError");
  el.textContent = text;
  el.style.color = isError ? "#d9756b" : "var(--gold)";
  el.style.display = "block";
}

// Esqueci minha senha
document.getElementById("authForgot").addEventListener("click", async () => {
  const email = document.getElementById("authEmail").value.trim();
  if (!email) {
    showAuthMessage("Digite seu e-mail no campo acima e clique em \"Esqueci minha senha\" de novo.");
    return;
  }
  const btn = document.getElementById("authForgot");
  btn.disabled = true;
  try {
    await sendPasswordResetEmail(auth, email);
    showAuthMessage("Se esse e-mail estiver cadastrado, enviamos um link para criar uma nova senha. Confira também o spam.", false);
  } catch (err) {
    console.error(err);
    const messages = {
      "auth/invalid-email": "E-mail inválido. Confira se digitou certo.",
      "auth/user-not-found": "Este e-mail não está cadastrado.",
      "auth/too-many-requests": "Muitas tentativas. Aguarde alguns minutos e tente de novo.",
      "auth/network-request-failed": "Sem conexão. Verifique a internet e tente de novo."
    };
    showAuthMessage(messages[err.code] || "Não foi possível enviar o e-mail. Tente novamente.");
  } finally {
    btn.disabled = false;
  }
});

document.getElementById("authForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const email = document.getElementById("authEmail").value.trim();
  const password = document.getElementById("authPassword").value;
  const name = document.getElementById("authName").value.trim();
  const whatsapp = document.getElementById("authWhatsapp").value.trim();
  const errorEl = document.getElementById("authError");
  const submitBtn = document.getElementById("authSubmit");
  errorEl.style.display = "none";
  submitBtn.disabled = true;
  try {
    if (authMode === "signup") {
      if (!name) throw { code: "auth/missing-name" };
      if (!whatsapp) throw { code: "auth/missing-whatsapp" };
      if (!isValidBrazilianMobile(whatsapp)) throw { code: "auth/invalid-whatsapp" };
      const streetNum = document.getElementById("authAddrStreetNum").value.trim();
      const neighborhood = document.getElementById("authAddrNeighborhood").value.trim();
      const city = document.getElementById("authAddrCity").value.trim();
      const address = (streetNum || neighborhood || city) ? {
        street: streetNum,
        complement: document.getElementById("authAddrComplement").value.trim(),
        neighborhood,
        city,
        cep: document.getElementById("authAddrCep").value.trim()
      } : null;
      const cred = await createUserWithEmailAndPassword(auth, email, password);
      await updateProfile(cred.user, { displayName: name });
      await setDoc(doc(db, "customers", cred.user.uid), { name, email, whatsapp, address, createdAt: serverTimestamp() });
    } else {
      await signInWithEmailAndPassword(auth, email, password);
    }
    closeAuth();
  } catch (err) {
    console.error(err);
    const messages = {
      "auth/email-already-in-use": "Esse e-mail já está cadastrado. Tente entrar.",
      "auth/invalid-email": "E-mail inválido. Confira se digitou certo.",
      "auth/weak-password": "Senha muito curta (mínimo 6 caracteres).",
      "auth/user-not-found": "Este e-mail não está cadastrado. Confira o e-mail ou crie uma conta.",
      "auth/wrong-password": "Senha incorreta. Tente de novo ou clique em \"Esqueci minha senha\".",
      "auth/invalid-credential": "E-mail ou senha incorretos. Confira os dados ou clique em \"Esqueci minha senha\".",
      "auth/user-disabled": "Esta conta foi desativada. Fale com a loja pelo WhatsApp.",
      "auth/too-many-requests": "Muitas tentativas. Aguarde alguns minutos ou redefina sua senha.",
      "auth/network-request-failed": "Sem conexão. Verifique a internet e tente de novo.",
      "auth/missing-name": "Preencha seu nome.",
      "auth/missing-whatsapp": "Preencha seu WhatsApp.",
      "auth/invalid-whatsapp": "WhatsApp inválido. Digite só números: DDD + número (ex: 91982386331)."
    };
    showAuthMessage(messages[err.code] || "Não foi possível concluir. Tente novamente.");
  } finally {
    submitBtn.disabled = false;
  }
});

onAuthStateChanged(auth, (user) => {
  currentUser = user;
  document.getElementById("accountToggle").textContent = user ? "Minha Conta" : "Entrar";
  if (unsubscribeOrders) { unsubscribeOrders(); unsubscribeOrders = null; }
  if (unsubscribeProfile) { unsubscribeProfile(); unsubscribeProfile = null; }
  if (user) {
    const q = query(collection(db, "orders"), where("customerId", "==", user.uid), orderBy("createdAt", "desc"));
    unsubscribeOrders = onSnapshot(q, (snap) => {
      myOrders = snap.docs.map(d => ({ id: d.id, ...d.data() }));
      renderAccount();
    }, (err) => console.error(err));
    unsubscribeProfile = onSnapshot(doc(db, "customers", user.uid), (snap) => {
      customerProfile = snap.exists() ? snap.data() : null;
      prefillCheckoutAddress();
    }, (err) => console.error(err));
  } else {
    myOrders = [];
    customerProfile = null;
  }
  renderAccount();
  renderCart();
});

function formatOrderDate(ts) {
  if (!ts || !ts.toDate) return "";
  return ts.toDate().toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
}
function formatAddress(addr) {
  if (!addr) return "endereço não informado";
  const line1 = [addr.street, addr.complement].filter(Boolean).join(", ");
  const line2 = [addr.neighborhood, addr.city].filter(Boolean).join(" - ");
  return [line1, line2, addr.cep].filter(Boolean).join(" · ");
}
function formatEstimatedDate(dateStr) {
  // dateStr no formato yyyy-mm-dd vindo de um <input type="date"> no admin
  const [y, m, d] = (dateStr || "").split("-");
  if (!y || !m || !d) return dateStr;
  return `${d}/${m}/${y}`;
}

function renderAccount() {
  const body = document.getElementById("accountBody");
  if (!currentUser) {
    body.innerHTML = `
      <p class="modal-sub" style="text-align:left; margin-bottom:16px;">Entre ou crie uma conta pra comprar e acompanhar seus pedidos.</p>
      <button class="btn btn-solid" id="accountLoginBtn">Entrar / Criar Conta</button>
    `;
    document.getElementById("accountLoginBtn").addEventListener("click", () => { closeAccount(); openAuth(); });
    return;
  }
  const orderRows = myOrders.length === 0
    ? `<p class="modal-sub" style="text-align:left;">Você ainda não fez nenhum pedido.</p>`
    : myOrders.map(o => {
      const status = STATUS_LABELS[o.status] ? o.status : "pendente";
      const deliveryLine = !o.deliveryMethod ? "" : o.deliveryMethod === "retirada"
        ? `<div class="order-delivery-info">Retirar em: ${escapeHtml(storeSettings.address || "endereço a confirmar")}</div>`
        : `<div class="order-delivery-info">Entrega em: ${escapeHtml(formatAddress(o.deliveryAddress))}</div>`;
      const etaLine = !o.paid ? "" : o.contactByWhatsapp
        ? `<div class="order-delivery-info">Vamos entrar em contato pelo WhatsApp com os detalhes.</div>`
        : o.estimatedDate
          ? `<div class="order-delivery-info">Previsão: ${escapeHtml(formatEstimatedDate(o.estimatedDate))}</div>`
          : "";
      return `
      <div style="border:1px solid var(--line); padding:14px; margin-bottom:10px; text-align:left;">
        <div style="display:flex; justify-content:space-between; font-family:'JetBrains Mono'; font-size:.72rem; color:var(--muted); margin-bottom:8px;">
          <span>${escapeHtml(o.txid || o.id)}</span>
          <span>${formatOrderDate(o.createdAt)}</span>
        </div>
        <div style="font-size:.85rem; margin-bottom:8px;">
          ${(o.items || []).map(i => `${i.qty}x ${escapeHtml(i.name)}`).join(", ")}
        </div>
        ${deliveryLine}
        ${etaLine}
        <div style="display:flex; justify-content:space-between; align-items:center; margin-top:8px;">
          <span class="price" style="font-family:'JetBrains Mono'; color:var(--gold);">${formatBRL(o.total || 0)}</span>
          <div style="display:flex; gap:6px; font-family:'JetBrains Mono'; font-size:.68rem; text-transform:uppercase;">
            <span style="padding:3px 8px; border:1px solid ${o.paid ? "var(--gold)" : "var(--line)"}; color:${o.paid ? "var(--gold)" : "var(--muted)"};">${o.paid ? "Pago" : "Aguardando pagamento"}</span>
            <span style="padding:3px 8px; border:1px solid ${status === "recebido" ? "var(--gold)" : "var(--line)"}; color:${status === "recebido" ? "var(--gold)" : "var(--muted)"};">${STATUS_LABELS[status]}</span>
          </div>
        </div>
        ${o.paid && o.deliveryMethod === "retirada" ? `<button type="button" class="btn btn-ghost order-support-btn" data-support-order="${o.id}" style="margin-top:10px;">Preciso de ajuda com esse pedido</button>` : ""}
      </div>
    `; }).join("");

  body.innerHTML = `
    <div style="margin-bottom:18px;">
      <div style="font-family:'Oswald'; font-size:1rem;">${escapeHtml(currentUser.displayName || "")}</div>
      <div class="modal-sub" style="margin:0;">${escapeHtml(currentUser.email || "")}</div>
    </div>
    <h4 style="font-family:'Oswald'; font-size:.85rem; letter-spacing:.1em; text-transform:uppercase; color:var(--gold); margin-bottom:12px;">Meus Pedidos</h4>
    ${orderRows}
    <button class="btn btn-ghost" id="accountLogoutBtn" style="margin-top:8px;">Sair da conta</button>
  `;
  document.getElementById("accountLogoutBtn").addEventListener("click", () => signOut(auth));
  body.querySelectorAll("[data-support-order]").forEach(btn =>
    btn.addEventListener("click", openSupport));
}

function openAccount() {
  document.getElementById("accountDrawer").classList.add("open");
  document.getElementById("accountOverlay").classList.add("open");
}
function closeAccount() {
  document.getElementById("accountDrawer").classList.remove("open");
  document.getElementById("accountOverlay").classList.remove("open");
}
document.getElementById("accountToggle").addEventListener("click", () => {
  if (currentUser) openAccount(); else openAuth();
});
document.getElementById("accountClose").addEventListener("click", closeAccount);
document.getElementById("accountOverlay").addEventListener("click", closeAccount);

// ---------- SUPPORT (bot simples: WhatsApp ou endereço no mapa) ----------
function openSupport() {
  document.getElementById("supportModal").classList.add("open");
}
document.getElementById("closeSupport").addEventListener("click", () => {
  document.getElementById("supportModal").classList.remove("open");
});
document.getElementById("supportModal").addEventListener("click", (e) => {
  if (e.target.id === "supportModal") document.getElementById("supportModal").classList.remove("open");
});
document.getElementById("supportWhatsappBtn").addEventListener("click", () => {
  const number = (storeSettings.whatsapp || "").replace(/\D/g, "");
  if (!number) return;
  window.open(`https://wa.me/${number}`, "_blank");
});
document.getElementById("supportMapsBtn").addEventListener("click", () => {
  const url = storeSettings.mapsLink || `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(storeSettings.address || "")}`;
  window.open(url, "_blank");
});

// ---------- CHECKOUT (Mercado Pago — Pix + Cartão, confirmação automática) ----------
function prefillCheckoutAddress() {
  if (!customerProfile || !customerProfile.address) return;
  const a = customerProfile.address;
  document.getElementById("checkoutAddrStreetNum").value = a.street || "";
  document.getElementById("checkoutAddrComplement").value = a.complement || "";
  document.getElementById("checkoutAddrNeighborhood").value = a.neighborhood || "";
  document.getElementById("checkoutAddrCity").value = a.city || "";
  document.getElementById("checkoutAddrCep").value = a.cep || "";
}

function setDeliveryMode(mode) {
  deliveryMode = mode;
  document.getElementById("deliveryModeEntrega").classList.toggle("active", mode === "entrega");
  document.getElementById("deliveryModeRetirada").classList.toggle("active", mode === "retirada");
  document.getElementById("checkoutAddressFields").style.display = mode === "entrega" ? "block" : "none";
}
document.getElementById("deliveryModeEntrega").addEventListener("click", () => setDeliveryMode("entrega"));
document.getElementById("deliveryModeRetirada").addEventListener("click", () => setDeliveryMode("retirada"));

document.getElementById("checkoutBtn").addEventListener("click", () => {
  const total = cartTotal();
  if (total <= 0) return;
  if (!currentUser) {
    closeCart();
    openAuth();
    return;
  }
  document.getElementById("checkoutTotalVal").textContent = formatBRL(total);
  document.getElementById("checkoutError").style.display = "none";
  setDeliveryMode(null);
  prefillCheckoutAddress();
  closeCart();
  document.getElementById("checkoutModal").classList.add("open");
});

document.getElementById("payMpBtn").addEventListener("click", async () => {
  const total = cartTotal();
  const errorEl = document.getElementById("checkoutError");
  const btn = document.getElementById("payMpBtn");
  errorEl.style.display = "none";

  if (!deliveryMode) {
    errorEl.textContent = "Escolha se quer receber em casa ou retirar na loja.";
    errorEl.style.display = "block";
    return;
  }
  if (!customerProfile || !customerProfile.whatsapp) {
    errorEl.textContent = "Seu cadastro está sem WhatsApp. Saia e crie uma conta nova com esse dado preenchido.";
    errorEl.style.display = "block";
    return;
  }

  let deliveryAddress = null;
  if (deliveryMode === "entrega") {
    deliveryAddress = {
      street: document.getElementById("checkoutAddrStreetNum").value.trim(),
      complement: document.getElementById("checkoutAddrComplement").value.trim(),
      neighborhood: document.getElementById("checkoutAddrNeighborhood").value.trim(),
      city: document.getElementById("checkoutAddrCity").value.trim(),
      cep: document.getElementById("checkoutAddrCep").value.trim()
    };
    if (!deliveryAddress.street || !deliveryAddress.neighborhood || !deliveryAddress.city) {
      errorEl.textContent = "Preencha rua/número, bairro e cidade pra entrega.";
      errorEl.style.display = "block";
      return;
    }
  }

  btn.disabled = true;
  btn.textContent = "Gerando pagamento...";

  const txid = "FG" + Date.now().toString().slice(-10);

  try {
    // 1. Salva o pedido no Firestore ANTES de ir pro Mercado Pago — é esse
    // documento que o webhook (netlify/functions/mp-webhook.js) atualiza
    // para "pago: true" assim que o pagamento é aprovado.
    const orderRef = await addDoc(collection(db, "orders"), {
      txid,
      total,
      customerId: currentUser.uid,
      customerName: currentUser.displayName || "",
      customerEmail: currentUser.email || "",
      customerWhatsapp: customerProfile.whatsapp,
      deliveryMethod: deliveryMode,
      deliveryAddress,
      paid: false,
      status: "pendente",
      estimatedDate: "",
      contactByWhatsapp: false,
      items: cart.map(i => ({ name: i.name, price: i.price, qty: i.qty, image: i.image || null })),
      createdAt: serverTimestamp()
    });

    // 2. Pede pro backend (Netlify Function) criar a preferência de pagamento
    // no Mercado Pago e devolver o link de checkout (Pix + Cartão).
    const res = await fetch("/.netlify/functions/create-preference", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        orderId: orderRef.id,
        total,
        items: cart.map(i => ({ name: i.name, price: i.price, qty: i.qty })),
        payerEmail: currentUser.email
      })
    });
    if (!res.ok) throw new Error("Falha ao criar pagamento");
    const data = await res.json();
    if (!data.init_point) throw new Error("Link de pagamento não retornado");

    cart = [];
    saveCart();
    window.location.href = data.init_point;
  } catch (err) {
    console.error(err);
    errorEl.textContent = "Não foi possível iniciar o pagamento. Tente novamente em instantes.";
    errorEl.style.display = "block";
    btn.disabled = false;
    btn.textContent = "Pagar com Pix ou Cartão";
  }
});

document.getElementById("closeCheckout").addEventListener("click", () => {
  document.getElementById("checkoutModal").classList.remove("open");
});
document.getElementById("checkoutModal").addEventListener("click", (e) => {
  if (e.target.id === "checkoutModal") document.getElementById("checkoutModal").classList.remove("open");
});

// ---------- HEADER SCROLL ----------
window.addEventListener("scroll", () => {
  document.getElementById("siteHeader").classList.toggle("scrolled", window.scrollY > 40);
});

renderCart();
