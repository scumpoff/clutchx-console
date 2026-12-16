// Console des licences ClutchX : application d'une page, sans dépendance.
// Connexion par l'API REST de Supabase Auth (mot de passe puis code TOTP), session gardée dans
// sessionStorage (effacée à la fermeture de l'onglet). Toutes les données passent par la fonction
// Edge « console », qui vérifie le compte staff à chaque appel et écrit chaque action au journal.
"use strict";
(() => {
  const CFG = window.CLUTCHX_CONSOLE;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ESC[c]);
  const CLE_SESSION = "clutchx-console-session";

  // ── Libellés ──────────────────────────────────────────────────────────────
  const RESULTATS = {
    valid: "Validée", rebind: "Changement de carte mère", invalid: "Refusée : clé invalide",
    other_pc: "Refusée : autre PC", unavailable: "Indécis : Polar ou base injoignable", bad_request: "Requête invalide",
    blocked: "Refusée : révoquée par le staff", polar_404: "Indécis : Polar ne connaît plus cette clé",
  };
  const ACTIONS = {
    chercher: "Recherche", dossier: "Consultation", revoquer: "Révocation", reactiver: "Réactivation",
    autoriser_changement: "Changement de carte mère autorisé", annuler_changement: "Changement annulé",
    renvoyer_cle: "Clé renvoyée par e-mail", lancer_tache: "Tâche lancée", refus_acces: "Accès refusé",
    staff_ajoute: "Compte staff ajouté",
  };
  const SERVICES = { licence: "Serveur de licences", site: "Site ClutchX", achat: "Lien d'achat Polar", release: "Dernière version publiée" };
  const TACHES = { surveillance: "Surveillance du service", sync: "Synchronisation Polar", controle: "Contrôle des ventes", relances: "Relances par e-mail", rapport: "Rapport hebdomadaire" };
  const STATUTS = {
    "active": "ok", "révoquée": "al", "remboursée": "am", "sans clé": "al", "refusée par Polar": "am",
  };

  // ── Formats ───────────────────────────────────────────────────────────────
  const TZ = { timeZone: "Europe/Paris" };
  const fmtDate = (iso) => iso ? new Date(iso).toLocaleString("fr-FR", { ...TZ, day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "—";
  const fmtJour = (iso) => iso ? new Date(iso).toLocaleDateString("fr-FR", { ...TZ, day: "2-digit", month: "2-digit", year: "numeric" }) : "—";
  const fmtMontant = (c, devise = "eur") => {
    const n = (Number(c) || 0) / 100;
    return n.toLocaleString("fr-FR", { style: "currency", currency: (devise || "eur").toUpperCase() });
  };
  const court = (s, n = 10) => s ? String(s).slice(0, n) : "—";
  const chipStatut = (s) => `<span class="chip ${STATUTS[s] ?? "nu"}">${esc(s)}</span>`;
  const chipEtat = (e) => e === "ok" ? `<span class="chip ok">En ligne</span>` : e === "warn"
    ? `<span class="chip am">À surveiller</span>` : e === "down" ? `<span class="chip al">En panne</span>` : `<span class="chip nu">Pas encore contrôlé</span>`;
  const oui = (v, texteOui = "Réglé", texteNon = "À régler") => v ? `<span class="chip ok">${texteOui}</span>` : `<span class="chip am">${texteNon}</span>`;

  function resume(detail) {
    if (!detail || typeof detail !== "object") return "";
    return Object.entries(detail).map(([k, v]) => {
      const val = Array.isArray(v) ? v.join(", ") : typeof v === "object" && v ? JSON.stringify(v) : String(v);
      return `${k} : ${val}`;
    }).join(" · ");
  }

  // ── Notifications ─────────────────────────────────────────────────────────
  let minuteurToast;
  function toast(texte, alerte = false) {
    const t = $("#toast");
    t.textContent = texte;
    t.className = "toast" + (alerte ? " al" : "");
    t.hidden = false;
    clearTimeout(minuteurToast);
    minuteurToast = setTimeout(() => (t.hidden = true), 5000);
  }

  // ── Session ───────────────────────────────────────────────────────────────
  let session = null;
  let moi = null;

  const maintenant = () => Math.floor(Date.now() / 1000);
  function lireSession() {
    try { return JSON.parse(sessionStorage.getItem(CLE_SESSION) || "null"); } catch { return null; }
  }
  function garder(s) {
    session = { access_token: s.access_token, refresh_token: s.refresh_token, expires_at: s.expires_at ?? maintenant() + (s.expires_in || 3600) };
    sessionStorage.setItem(CLE_SESSION, JSON.stringify(session));
  }
  function oublier() {
    session = null;
    moi = null;
    sessionStorage.removeItem(CLE_SESSION);
  }

  function messageAuth(j, statut) {
    const code = j.error_code || j.code || j.error || "";
    const texte = String(j.msg || j.message || j.error_description || "");
    if (code === "invalid_credentials" || /invalid login/i.test(texte)) return "Adresse ou mot de passe incorrect.";
    if (code === "mfa_verification_failed" || /invalid totp|code/i.test(texte) && statut === 422) return "Code incorrect ou expiré.";
    if (code === "over_request_rate_limit" || statut === 429) return "Trop d'essais : attends quelques minutes.";
    if (code === "email_not_confirmed") return "Adresse e-mail pas encore confirmée.";
    return `Connexion impossible (${texte || statut}).`;
  }

  async function auth(chemin, { methode = "POST", corps, jeton } = {}) {
    const r = await fetch(`${CFG.supabaseUrl}/auth/v1/${chemin}`, {
      method: methode,
      headers: { apikey: CFG.publishableKey, "content-type": "application/json", ...(jeton ? { authorization: `Bearer ${jeton}` } : {}) },
      body: corps ? JSON.stringify(corps) : undefined,
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(messageAuth(j, r.status));
    return j;
  }

  let rafraichissement = null;
  async function jetonFrais() {
    if (!session) throw new Error("Connexion requise.");
    if (session.expires_at - 60 > maintenant()) return session.access_token;
    rafraichissement ??= auth("token?grant_type=refresh_token", { corps: { refresh_token: session.refresh_token } })
      .then(garder).finally(() => (rafraichissement = null));
    await rafraichissement;
    return session.access_token;
  }

  class ErreurApi extends Error {
    constructor(message, code, statut) { super(message); this.code = code; this.statut = statut; }
  }

  const appel = (jeton, action, donnees) => fetch(`${CFG.supabaseUrl}/functions/v1/console`, {
    method: "POST",
    headers: { authorization: `Bearer ${jeton}`, apikey: CFG.publishableKey, "content-type": "application/json" },
    body: JSON.stringify({ action, ...donnees }),
  });

  async function api(action, donnees = {}) {
    let jeton;
    try { jeton = await jetonFrais(); } catch { return finSession("Ta session a expiré : reconnecte-toi."); }
    let r;
    try {
      r = await appel(jeton, action, donnees);
    } catch {
      // La passerelle répond 401 sans en-têtes CORS quand le jeton est refusé : le navigateur
      // n'y voit qu'une erreur réseau. On force un rafraîchissement et on réessaie une fois.
      try {
        session.expires_at = 0;
        r = await appel(await jetonFrais(), action, donnees);
      } catch {
        throw new ErreurApi("Serveur injoignable : vérifie ta connexion, puis recharge la page.", "reseau", 0);
      }
    }
    const j = await r.json().catch(() => ({}));
    if (r.status === 401 && j.error === "mfa_requise") { etapeMfa(); throw new ErreurApi(j.message, j.error, 401); }
    if (r.status === 401) return finSession("Ta session a expiré : reconnecte-toi.");
    if (!r.ok) throw new ErreurApi(j.message || `Erreur ${r.status}.`, j.error, r.status);
    return j;
  }

  function finSession(message) {
    oublier();
    afficherConnexion(message);
    throw new ErreurApi(message, "session", 401);
  }

  // ── Écrans de connexion ───────────────────────────────────────────────────
  function messageConnexion(texte, info = false) {
    const m = $("#auth-msg");
    m.textContent = texte || "";
    m.className = "msg" + (info ? " info" : "");
    m.hidden = !texte;
  }

  function formulaire(id) {
    for (const f of ["#f-connexion", "#f-mfa", "#f-inscription-mfa"]) $(f).hidden = f !== id;
  }

  function afficherConnexion(message) {
    $("#ecran-console").hidden = true;
    $("#ecran-connexion").hidden = false;
    formulaire("#f-connexion");
    messageConnexion(message);
    $("#c-email").focus();
  }

  let facteurEnCours = null;

  async function etapeMfa() {
    $("#ecran-console").hidden = true;
    $("#ecran-connexion").hidden = false;
    messageConnexion("");
    try {
      const jeton = await jetonFrais();
      const user = await auth("user", { methode: "GET", jeton });
      const totp = (user.factors || []).filter((f) => f.factor_type === "totp");
      const verifie = totp.find((f) => f.status === "verified");
      if (verifie) {
        facteurEnCours = verifie.id;
        formulaire("#f-mfa");
        $("#m-code").value = "";
        $("#m-code").focus();
        return;
      }
      // Inscriptions abandonnées : on les retire avant d'en créer une nouvelle.
      for (const f of totp) await auth(`factors/${f.id}`, { methode: "DELETE", jeton }).catch(() => {});
      const e = await auth("factors", { jeton, corps: { factor_type: "totp", friendly_name: `Console ClutchX ${new Date().toISOString().slice(0, 16)}`, issuer: "ClutchX" } });
      facteurEnCours = e.id;
      $("#i-qr").src = e.totp.qr_code;
      $("#i-secret").textContent = e.totp.secret;
      formulaire("#f-inscription-mfa");
      $("#i-code").value = "";
      $("#i-code").focus();
    } catch (e) {
      messageConnexion(e.message);
    }
  }

  async function validerCode(code) {
    if (!/^\d{6}$/.test(code)) { messageConnexion("Le code fait 6 chiffres."); return; }
    try {
      const jeton = await jetonFrais();
      const ch = await auth(`factors/${facteurEnCours}/challenge`, { jeton });
      const res = await auth(`factors/${facteurEnCours}/verify`, { jeton, corps: { challenge_id: ch.id, code } });
      garder(res);
      await demarrer();
    } catch (e) {
      messageConnexion(e.message);
    }
  }

  $("#f-connexion").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const email = $("#c-email").value.trim();
    const mdp = $("#c-mdp").value;
    if (!email || !mdp) { messageConnexion("Saisis ton adresse et ton mot de passe."); return; }
    const bouton = ev.submitter;
    if (bouton) bouton.disabled = true;
    try {
      garder(await auth("token?grant_type=password", { corps: { email, password: mdp } }));
      $("#c-mdp").value = "";
      await demarrer();
    } catch (e) {
      if (e.code !== "session") messageConnexion(e.message);
    } finally {
      if (bouton) bouton.disabled = false;
    }
  });
  $("#f-mfa").addEventListener("submit", (ev) => { ev.preventDefault(); validerCode($("#m-code").value.trim()); });
  $("#f-inscription-mfa").addEventListener("submit", (ev) => { ev.preventDefault(); validerCode($("#i-code").value.trim()); });

  async function deconnexion() {
    const jeton = session?.access_token;
    oublier();
    if (jeton) auth("logout", { jeton }).catch(() => {});
    afficherConnexion("Tu es déconnecté.");
  }

  async function demarrer() {
    try {
      moi = await api("moi");
    } catch (e) {
      if (e.code === "non_staff" || e.code === "inactif") {
        const jeton = session?.access_token;
        oublier();
        if (jeton) auth("logout", { jeton }).catch(() => {});
        afficherConnexion(e.message);
      } else if (e.code !== "session") {
        afficherConnexion(e.message);
      }
      return;
    }
    if (!moi.pret) return etapeMfa();
    $("#ecran-connexion").hidden = true;
    $("#ecran-console").hidden = false;
    $("#u-email").textContent = moi.email;
    $("#u-role").textContent = moi.role === "admin" ? "Administrateur" : "Staff";
    route();
  }

  // ── Navigation ────────────────────────────────────────────────────────────
  const VUES = { tableau: vueTableau, licences: vueLicences, anomalies: vueAnomalies, taches: vueTaches, journal: vueJournal };

  function route() {
    if (!moi?.pret) return;
    const [nom, arg] = (location.hash.slice(1) || "tableau").split("/");
    const vue = VUES[nom] ? nom : "tableau";
    for (const a of $$(".it")) a.classList.toggle("on", a.dataset.vue === vue);
    const ct = $("#contenu");
    ct.innerHTML = `<p class="charge">Chargement…</p>`;
    VUES[vue](ct, arg ? decodeURIComponent(arg) : null).catch((e) => {
      if (e.code === "session" || e.code === "mfa_requise") return;
      ct.innerHTML = `<p class="msg">${esc(e.message)}</p>`;
    });
  }
  window.addEventListener("hashchange", route);

  function entete(titre, sousTitre, droite = "") {
    return `<div class="entete"><div class="col"><h1 class="h1">${esc(titre)}</h1>${sousTitre ? `<p class="mut">${esc(sousTitre)}</p>` : ""}</div><span class="sp"></span>${droite}</div>`;
  }

  function majCompteurAnomalies(n) {
    const b = $("#nb-anomalies");
    b.textContent = n ? String(n) : "";
    b.className = "n" + (n ? " al" : "");
  }

  // ── Tableau de bord ───────────────────────────────────────────────────────
  async function vueTableau(ct) {
    const d = await api("tableau", { jours: 30 });
    const jours = d.jours || [];
    const t = d.totaux || {};
    const somme = (k) => jours.reduce((s, j) => s + (Number(j[k]) || 0), 0);
    const cfg = d.config || {};
    majCompteurAnomalies(t.anomalies);

    const req = d.requetes_24h || {};
    const lignesReq = Object.keys(req).length
      ? Object.entries(req).sort((a, b) => b[1] - a[1]).map(([k, n]) => `<div class="kv"><span>${esc(RESULTATS[k] ?? k)}</span><b>${esc(n)}</b></div>`).join("")
      : `<p class="vide">Aucune requête de licence sur 24 h.</p>`;

    const services = ["licence", "site", "achat", "release"].map((id) => {
      const s = (d.services || []).find((x) => x.check_id === id);
      return `<div class="ligne"><div class="col"><b>${esc(SERVICES[id])}</b><span class="mut3">${esc(s?.detail ?? "Le premier contrôle passe à h+07.")}</span></div>${chipEtat(s?.state)}</div>`;
    }).join("");

    ct.innerHTML = `
      ${entete("Tableau de bord", "30 derniers jours, heure de Paris.")}
      ${cfg.polar_relie ? "" : `<p class="msg info">Polar n'est pas encore relié (secret POLAR_ACCESS_TOKEN) : ventes et clés non activées restent à zéro. Les activations, refus et la surveillance fonctionnent déjà.</p>`}
      <div class="g4">
        <div class="c kpi"><span class="lbl">Ventes</span><span class="big">${somme("ventes")}</span><span class="sous">${esc(fmtMontant(somme("chiffre")))} net des remboursements</span></div>
        <div class="c kpi"><span class="lbl">Activations</span><span class="big">${somme("activations")}</span><span class="sous">${esc(t.licences ?? 0)} licences liées au total, ${esc(t.changements ?? 0)} changement(s) de carte</span></div>
        <div class="c kpi"><span class="lbl">Clés non activées</span><span class="big">${esc(t.non_activees ?? 0)}</span><span class="sous">commandes payées sans activation</span></div>
        <div class="c kpi"><span class="lbl">Anomalies ouvertes</span><span class="big">${esc(t.anomalies ?? 0)}</span><span class="sous"><a href="#anomalies" class="mut">Voir le contrôle des ventes</a></span></div>
      </div>
      <div class="g2">
        <section class="c col gap">
          <div class="row"><h2 class="h2">Par jour</h2><span class="sp"></span>
            <div class="seg" role="tablist"><button type="button" class="on" data-serie="ventes">Ventes</button><button type="button" data-serie="activations">Activations</button><button type="button" data-serie="refus">Refus autre PC</button></div></div>
          <div class="barres" id="barres"></div>
        </section>
        <section class="c col gap"><h2 class="h2">Service</h2><div class="liste">${services}</div></section>
      </div>
      <div class="g2e">
        <section class="c col gap"><h2 class="h2">Requêtes de licence, 24 h</h2><div>${lignesReq}</div></section>
        <section class="c col gap"><h2 class="h2">Réglages du SAV</h2><div>
          <div class="kv"><span>Polar relié (ventes, clés)</span>${oui(cfg.polar_relie)}</div>
          <div class="kv"><span>Mode Polar</span><b>${cfg.polar_bac_a_sable ? "Bac à sable" : "Production"}</b></div>
          <div class="kv"><span>Envoi d'e-mails</span>${oui(cfg.email_pret)}</div>
          <div class="kv"><span>Relances automatiques</span>${oui(cfg.relances_actives, "Actives", "Désactivées")}</div>
          <div class="kv"><span>Webhook des alertes</span>${oui(cfg.webhook_alertes)}</div>
          <div class="kv"><span>Webhook du rapport</span>${oui(cfg.webhook_rapport)}</div>
        </div></section>
      </div>`;

    const dessiner = (serie) => {
      const max = Math.max(1, ...jours.map((j) => Number(j[serie]) || 0));
      const zone = $("#barres", ct);
      zone.innerHTML = jours.map((j, i) => {
        const v = Number(j[serie]) || 0;
        const etiquette = i % 5 === 0 || i === jours.length - 1 ? fmtJour(j.jour).slice(0, 5) : "";
        return `<div class="b${v ? " v" : ""}" title="${esc(fmtJour(j.jour))} : ${v}">${v ? `<em>${v}</em>` : ""}<i data-h="${Math.round((v / max) * 100)}"></i><span>${esc(etiquette)}</span></div>`;
      }).join("");
      for (const b of $$("i[data-h]", zone)) b.style.height = `calc(${b.dataset.h}% - 30px)`;
    };
    dessiner("ventes");
    for (const b of $$(".seg button", ct)) {
      b.addEventListener("click", () => {
        for (const x of $$(".seg button", ct)) x.classList.toggle("on", x === b);
        dessiner(b.dataset.serie);
      });
    }
  }

  // ── Licences ──────────────────────────────────────────────────────────────
  let derniereRecherche = "";

  async function vueLicences(ct, cle) {
    ct.innerHTML = `
      ${entete("Licences", "Cherche par e-mail, clé de licence, commande Polar ou empreinte de clé.")}
      <form class="recherche" id="f-recherche" role="search">
        <svg class="i" viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/></svg>
        <input id="q" autocomplete="off" spellcheck="false" placeholder="jean@exemple.fr, CLUTCHX-…, identifiant de commande, empreinte" aria-label="Recherche">
        <button class="btn pri pt" type="submit">Chercher</button>
      </form>
      <section class="c" id="resultats" hidden></section>
      <div id="dossier"></div>`;
    $("#q", ct).value = derniereRecherche;
    $("#f-recherche", ct).addEventListener("submit", (ev) => { ev.preventDefault(); chercher(ct); });
    if (cle) await ouvrirDossier(ct, /^[0-9a-f]{64}$/.test(cle) ? { key_hash: cle } : { order_id: cle });
    else if (derniereRecherche) await chercher(ct);
    else $("#q", ct).focus();
  }

  async function chercher(ct) {
    const q = $("#q", ct).value.trim();
    derniereRecherche = /@|^[0-9a-f-]+$/i.test(q) ? q : ""; // jamais garder une clé en clair en mémoire
    const zone = $("#resultats", ct);
    zone.hidden = false;
    zone.innerHTML = `<p class="charge">Recherche…</p>`;
    $("#dossier", ct).innerHTML = "";
    try {
      const r = await api("chercher", { q });
      if (!r.resultats.length) { zone.innerHTML = `<p class="vide">Aucun résultat.</p>`; return; }
      zone.innerHTML = `<div class="liste">${r.resultats.map((x, i) => `
        <div class="ligne clic" data-i="${i}" tabindex="0" role="button">
          <div class="col"><b>${esc(x.email ?? "E-mail inconnu")}</b>
            <span class="mut3">${x.order_id ? `Commande ${esc(court(x.order_id, 8))} · ` : ""}${x.key_hash ? `Clé ${esc(court(x.key_hash, 12))}` : "Sans clé"} · ${esc(fmtJour(x.date))}</span></div>
          ${chipStatut(x.statut)}
        </div>`).join("")}</div>`;
      for (const l of $$(".ligne.clic", zone)) {
        const x = r.resultats[Number(l.dataset.i)];
        const ouvrir = () => {
          for (const y of $$(".ligne.clic", zone)) y.classList.toggle("sel", y === l);
          ouvrirDossier(ct, x.key_hash ? { key_hash: x.key_hash } : { order_id: x.order_id });
        };
        l.addEventListener("click", ouvrir);
        l.addEventListener("keydown", (ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); ouvrir(); } });
      }
      if (r.resultats.length === 1) $(".ligne.clic", zone).click();
    } catch (e) {
      if (e.code !== "session") zone.innerHTML = `<p class="msg">${esc(e.message)}</p>`;
    }
  }

  async function ouvrirDossier(ct, cible) {
    const zone = $("#dossier", ct);
    zone.innerHTML = `<p class="charge">Ouverture du dossier…</p>`;
    let d;
    try {
      d = await api("dossier", cible);
    } catch (e) {
      if (e.code !== "session") zone.innerHTML = `<p class="msg">${esc(e.message)}</p>`;
      return;
    }
    const cmd = d.commandes?.[0];
    const lic = d.licence;
    const email = cmd?.customer_email ?? lic?.customer_email ?? "E-mail inconnu";
    const statut = d.blocage ? "révoquée" : cmd?.status === "refunded" ? "remboursée" : lic ? (lic.status === "granted" ? "active" : "refusée par Polar") : cmd && !d.key_hash ? "sans clé" : "non activée";
    const admin = moi.role === "admin";

    const blocCommande = d.commandes?.length ? d.commandes.map((c) => `
      <div class="kv"><span>Commande</span><b class="mono">${esc(c.order_id)}</b></div>
      <div class="kv"><span>Date</span><b>${esc(fmtDate(c.created_at))}</b></div>
      <div class="kv"><span>Montant</span><b>${esc(fmtMontant(c.amount, c.currency))}${c.refunded_amount ? ` (remboursé ${esc(fmtMontant(c.refunded_amount, c.currency))})` : ""}</b></div>
      <div class="kv"><span>Statut Polar</span><b>${esc({ paid: "Payée", refunded: "Remboursée", partially_refunded: "Remboursée en partie" }[c.status] ?? c.status)}</b></div>
      <div class="kv"><span>Clé chez Polar</span><b>${esc(c.display_key ?? "—")} · ${esc({ granted: "accordée", revoked: "révoquée", disabled: "désactivée" }[c.key_status] ?? "inconnue")}</b></div>
      ${c.country ? `<div class="kv"><span>Pays</span><b>${esc(c.country)}</b></div>` : ""}`).join("")
      : `<p class="vide">Aucune commande Polar connue pour cette clé${d.key_hash ? " (Polar pas encore relié, ou clé du bac à sable)" : ""}.</p>`;

    const blocLicence = lic ? `
      <div class="kv"><span>PC lié (empreinte de la carte mère)</span><b class="mono">${esc(lic.board_court)}…</b></div>
      <div class="kv"><span>Première activation</span><b>${esc(fmtDate(lic.created_at))}</b></div>
      <div class="kv"><span>Dernière vérification</span><b>${esc(fmtDate(lic.last_seen_at))}</b></div>
      <div class="kv"><span>Statut Polar vu par le serveur</span><b>${esc(lic.status === "granted" ? "accordée" : "refusée")}</b></div>
      <div class="kv"><span>Exception de changement de carte</span><b>${lic.rebind_allowed ? "autorisée, en attente" : lic.rebinds >= 1 ? `utilisée (${esc(lic.rebinds)})` : "disponible"}</b></div>`
      : `<p class="vide">Jamais activée : aucun PC lié.</p>`;

    const blocage = d.blocage ? `<p class="msg">Révoquée le ${esc(fmtDate(d.blocage.blocked_at))} par ${esc(d.blocage.staff_email ?? "?")} : ${esc(d.blocage.reason)}</p>` : "";

    const boutons = [];
    if (d.key_hash) {
      boutons.push(d.blocage
        ? `<button class="btn sec" data-act="reactiver">Réactiver la clé</button>`
        : `<button class="btn dgr" data-act="revoquer">Révoquer la clé</button>`);
      if (lic) {
        boutons.push(lic.rebind_allowed
          ? `<button class="btn sec" data-act="annuler_changement">Retirer le changement autorisé</button>`
          : `<button class="btn pri" data-act="autoriser_changement"${lic.rebinds >= 1 && !admin ? " disabled title=\"Exception déjà utilisée\"" : ""}>Autoriser un changement de carte mère</button>`);
      }
      if (d.commandes?.length) boutons.push(`<button class="btn sec" data-act="renvoyer_cle">Renvoyer la clé par e-mail</button>`);
    }

    const evts = d.evenements?.length ? `<table><thead><tr><th>Date</th><th>Résultat</th><th>PC</th><th>Origine</th></tr></thead><tbody>${d.evenements.map((e) => `
      <tr><td>${esc(fmtDate(e.at))}</td><td><b>${esc(RESULTATS[e.outcome] ?? e.outcome)}</b></td>
      <td><span class="mono">${esc(e.board ?? "—")}</span>${e.meme_pc === true ? " · PC lié" : e.meme_pc === false ? " · autre PC" : ""}</td>
      <td class="mono">${esc(e.origine ?? "—")}</td></tr>`).join("")}</tbody></table>`
      : `<p class="vide">Aucune requête de licence sur les 30 derniers jours.</p>`;

    const acts = d.actions?.length ? `<table><thead><tr><th>Date</th><th>Staff</th><th>Action</th><th>Détail</th></tr></thead><tbody>${d.actions.map((a) => `
      <tr><td>${esc(fmtDate(a.at))}</td><td>${esc(a.staff_email ?? "—")}</td><td><b>${esc(ACTIONS[a.action] ?? a.action)}</b>${a.ok ? "" : ` <span class="chip al nu">échec</span>`}</td><td>${esc(resume(a.detail))}</td></tr>`).join("")}</tbody></table>`
      : `<p class="vide">Aucune action du staff.</p>`;

    const anos = d.anomalies?.filter((a) => !a.resolved_at) ?? [];

    zone.innerHTML = `
      <section class="c col gap">
        <div class="row wrap"><div class="col"><h2 class="h1">${esc(email)}</h2>
          <span class="mut3">${d.key_hash ? `Empreinte de la clé <span class="mono">${esc(d.key_hash)}</span>` : "Commande sans clé de licence"}</span></div>
          <span class="sp"></span>${chipStatut(statut)}</div>
        ${blocage}
        ${anos.map((a) => `<p class="msg${a.severity === "info" ? " info" : ""}">${esc(a.detail)}</p>`).join("")}
        ${boutons.length ? `<div class="actions">${boutons.join("")}</div>` : ""}
      </section>
      <div class="g2e">
        <section class="c col gap"><h2 class="h2">Commande Polar</h2><div>${blocCommande}</div></section>
        <section class="c col gap"><h2 class="h2">Licence et PC lié</h2><div>${blocLicence}</div>
          ${d.relance ? `<div class="kv"><span>Relance « non activée »</span><b>${esc(d.relance.outcome === "sent" ? "envoyée" : "échec")} le ${esc(fmtDate(d.relance.sent_at))}</b></div>` : ""}</section>
      </div>
      <section class="c col gap"><h2 class="h2">Activations et refus</h2>${evts}</section>
      <section class="c col gap"><h2 class="h2">Journal du staff pour cette clé</h2>${acts}</section>`;

    for (const b of $$("[data-act]", zone)) b.addEventListener("click", () => agir(ct, b.dataset.act, d, admin));
    zone.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function agir(ct, act, d, admin) {
    const kh = d.key_hash;
    const rouvrir = () => ouvrirDossier(ct, { key_hash: kh });
    const defs = {
      revoquer: { titre: "Révoquer la clé", texte: "Le serveur de licences refusera cette clé, même si Polar l'accorde encore. L'app revient à l'écran d'activation à sa prochaine vérification (au plus 6 h si elle est en ligne). Réversible.", motif: true, libelle: "Révoquer" },
      reactiver: { titre: "Réactiver la clé", texte: "Retire la révocation faite depuis la console. Si la clé est remboursée ou révoquée chez Polar, le serveur continuera de la refuser.", motif: true, libelle: "Réactiver" },
      autoriser_changement: {
        titre: "Changement de carte mère",
        texte: d.licence?.rebinds >= 1
          ? "L'exception unique a déjà servi. Seul un administrateur peut en accorder une seconde, sur preuve."
          : "Exception unique, sur preuve (panne, réparation). La prochaine activation, sur la nouvelle carte mère, sera acceptée une fois puis la clé y sera liée.",
        motif: true, forcer: admin && d.licence?.rebinds >= 1, libelle: "Autoriser",
      },
      annuler_changement: { titre: "Retirer le changement autorisé", texte: "La clé restera liée à la carte mère actuelle.", motif: true, libelle: "Retirer" },
      renvoyer_cle: { titre: "Renvoyer la clé par e-mail", texte: "La clé est relue chez Polar et envoyée à l'adresse de la commande, jamais à une autre. Trois envois au plus par jour.", motif: false, libelle: "Envoyer" },
    };
    const def = defs[act];
    ouvrirModale(def, async (motif, forcer) => {
      const r = await api(act, { key_hash: kh, motif, forcer });
      toast(r.message || "Fait.");
      rouvrir();
    });
  }

  // ── Fenêtre de confirmation ───────────────────────────────────────────────
  let surConfirmation = null;
  function ouvrirModale(def, action) {
    $("#mod-titre").textContent = def.titre;
    $("#mod-texte").textContent = def.texte;
    $("#mod-champ-motif").hidden = !def.motif;
    $("#mod-motif").value = "";
    $("#mod-champ-forcer").hidden = !def.forcer;
    $("#mod-forcer").checked = false;
    $("#mod-ok").textContent = def.libelle;
    $("#mod-msg").hidden = true;
    $("#modale").hidden = false;
    surConfirmation = { def, action };
    (def.motif ? $("#mod-motif") : $("#mod-ok")).focus();
  }
  function fermerModale() { $("#modale").hidden = true; surConfirmation = null; }

  $("#f-modale").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    if (!surConfirmation) return;
    const { def, action } = surConfirmation;
    const motif = $("#mod-motif").value.trim();
    if (def.motif && motif.length < 5) { montrerErreurModale("Indique un motif (5 caractères au moins)."); return; }
    $("#mod-ok").disabled = true;
    try {
      await action(motif, $("#mod-forcer").checked);
      fermerModale();
    } catch (e) {
      if (e.code !== "session") montrerErreurModale(e.message);
    } finally {
      $("#mod-ok").disabled = false;
    }
  });
  function montrerErreurModale(t) { const m = $("#mod-msg"); m.textContent = t; m.hidden = false; }
  document.addEventListener("keydown", (ev) => { if (ev.key === "Escape" && !$("#modale").hidden) fermerModale(); });
  $("#modale").addEventListener("click", (ev) => { if (ev.target.id === "modale") fermerModale(); });

  // ── Anomalies ─────────────────────────────────────────────────────────────
  async function vueAnomalies(ct) {
    const d = await api("anomalies");
    const lib = d.libelles || {};
    const ouvertes = d.anomalies.filter((a) => !a.resolved_at);
    const resolues = d.anomalies.filter((a) => a.resolved_at);
    majCompteurAnomalies(ouvertes.length);
    const gravite = (s) => s === "alerte" ? `<span class="chip al">Alerte</span>` : s === "surveiller" ? `<span class="chip am">À surveiller</span>` : `<span class="chip nu">Information</span>`;
    const ligne = (a) => {
      const cible = a.key_hash || a.order_id;
      return `<div class="ligne"><div class="col"><b>${esc(lib[a.kind] ?? a.kind)}</b>
        <span class="mut">${esc(a.detail)}</span>
        <span class="mut3">${a.customer_email ? `${esc(a.customer_email)} · ` : ""}vue depuis le ${esc(fmtJour(a.first_seen))}${a.resolved_at ? ` · résolue le ${esc(fmtJour(a.resolved_at))}` : ""}</span></div>
        ${a.resolved_at ? "" : gravite(a.severity)}
        ${cible ? `<a class="btn sec pt" href="#licences/${esc(encodeURIComponent(cible))}">Dossier</a>` : ""}</div>`;
    };
    ct.innerHTML = `
      ${entete("Anomalies", "Contrôle des ventes, chaque jour à 07:15 (Paris, hiver). Une anomalie se ferme seule quand sa cause disparaît.")}
      <section class="c col gap"><h2 class="h2">Ouvertes</h2><div class="liste">${ouvertes.length ? ouvertes.map(ligne).join("") : `<p class="vide">Aucune anomalie ouverte.</p>`}</div></section>
      <section class="c col gap"><h2 class="h2">Résolues ces 14 derniers jours</h2><div class="liste">${resolues.length ? resolues.map(ligne).join("") : `<p class="vide">Rien de résolu récemment.</p>`}</div></section>`;
  }

  // ── Tâches planifiées ─────────────────────────────────────────────────────
  async function vueTaches(ct) {
    const d = await api("taches");
    const admin = moi.role === "admin";
    const derniere = (id) => d.executions.find((x) => x.task === id);
    const lignes = d.taches.map((t) => {
      const x = derniere(t.id);
      const etat = !x ? `<span class="chip nu">Jamais lancée</span>` : x.ok ? `<span class="chip ok">Réussie</span>` : `<span class="chip al">Échec</span>`;
      return `<tr><td><b>${esc(TACHES[t.id] ?? t.id)}</b><br><span class="mut3">${esc(t.role)}</span></td>
        <td>${esc(t.horaire)}</td>
        <td>${etat}<br><span class="mut3">${x ? esc(fmtDate(x.at)) : ""}</span></td>
        <td>${x ? esc(resume(x.summary).slice(0, 400)) : ""}</td>
        <td>${admin ? `<button class="btn sec pt" data-tache="${esc(t.id)}">Lancer</button>` : ""}</td></tr>`;
    }).join("");
    const cfg = d.config || {};
    ct.innerHTML = `
      ${entete("Tâches planifiées", "pg_cron appelle la fonction « sav » ; alertes et rapport partent sur les webhooks Discord du staff.")}
      <section class="c"><table><thead><tr><th>Tâche</th><th>Horaire</th><th>Dernière exécution</th><th>Résumé</th><th></th></tr></thead><tbody>${lignes}</tbody></table></section>
      <div class="g2e">
        <section class="c col gap"><h2 class="h2">Surveillance</h2><div class="liste">${["licence", "site", "achat", "release"].map((id) => {
          const s = d.services.find((x) => x.check_id === id);
          return `<div class="ligne"><div class="col"><b>${esc(SERVICES[id])}</b><span class="mut3">${esc(s?.detail ?? "Pas encore contrôlé.")}${s ? ` · depuis le ${esc(fmtDate(s.since))}` : ""}</span></div>${chipEtat(s?.state)}</div>`;
        }).join("")}</div></section>
        <section class="c col gap"><h2 class="h2">Ce qui manque</h2><div>
          <div class="kv"><span>POLAR_ACCESS_TOKEN</span>${oui(cfg.polar_relie)}</div>
          <div class="kv"><span>DISCORD_WEBHOOK_ALERTES</span>${oui(cfg.webhook_alertes)}</div>
          <div class="kv"><span>DISCORD_WEBHOOK_RAPPORT</span>${oui(cfg.webhook_rapport)}</div>
          <div class="kv"><span>Envoi d'e-mails</span>${cfg.email_pret ? oui(true) : `<b>${esc((cfg.email_manque || []).join(", "))}</b>`}</div>
          <div class="kv"><span>Relances automatiques</span>${oui(cfg.relances_actives, "Actives", "Désactivées")}</div>
          <p class="mut3">Où les régler : console/LISEZMOI.md, section « Secrets à renseigner ».</p>
        </div></section>
      </div>
      <section class="c col gap"><h2 class="h2">Historique</h2>${d.executions.length ? `<table><thead><tr><th>Date</th><th>Tâche</th><th>Durée</th><th>Résumé</th></tr></thead><tbody>${d.executions.slice(0, 40).map((x) => `
        <tr><td>${esc(fmtDate(x.at))}</td><td><b>${esc(TACHES[x.task] ?? x.task)}</b> ${x.ok ? "" : `<span class="chip al nu">échec</span>`}</td><td>${esc(((x.ms || 0) / 1000).toFixed(1))} s</td><td>${esc(resume(x.summary).slice(0, 300))}</td></tr>`).join("")}</tbody></table>` : `<p class="vide">Aucune exécution pour l'instant.</p>`}</section>`;
    for (const b of $$("[data-tache]", ct)) {
      b.addEventListener("click", async () => {
        b.disabled = true;
        b.textContent = "En cours…";
        try {
          const r = await api("lancer_tache", { task: b.dataset.tache });
          toast(r.ok ? `${TACHES[r.tache]} : terminée.` : `${TACHES[r.tache]} : échec.`, !r.ok);
          route();
        } catch (e) {
          if (e.code !== "session") toast(e.message, true);
          b.disabled = false;
          b.textContent = "Lancer";
        }
      });
    }
  }

  // ── Journal du staff ──────────────────────────────────────────────────────
  async function vueJournal(ct) {
    const d = await api("journal", { limite: 300 });
    ct.innerHTML = `
      ${entete("Journal du staff", "Chaque recherche, consultation et action, en ajout seul : rien ne peut y être modifié ni effacé.")}
      <section class="c">${d.actions.length ? `<table><thead><tr><th>Date</th><th>Staff</th><th>Action</th><th>Clé</th><th>Détail</th></tr></thead><tbody>${d.actions.map((a) => `
        <tr><td>${esc(fmtDate(a.at))}</td><td>${esc(a.staff_email ?? "—")}</td>
        <td><b>${esc(ACTIONS[a.action] ?? a.action)}</b>${a.ok ? "" : ` <span class="chip al nu">échec</span>`}</td>
        <td>${a.key_hash ? `<a class="mono" href="#licences/${esc(a.key_hash)}">${esc(court(a.key_hash, 12))}</a>` : "—"}</td>
        <td>${esc(resume(a.detail))}</td></tr>`).join("")}</tbody></table>` : `<p class="vide">Journal vide.</p>`}</section>`;
  }

  // ── Démarrage ─────────────────────────────────────────────────────────────
  document.addEventListener("click", (ev) => {
    const a = ev.target.closest("[data-action]");
    if (!a) return;
    if (a.dataset.action === "deconnexion") deconnexion();
    if (a.dataset.action === "fermer-modale") fermerModale();
  });

  session = lireSession();
  if (session) demarrer(); else afficherConnexion("");
})();
