import express from "express";
import path from "path";
import { createServer as createViteServer } from "vite";
import { initializeApp as initFirebaseApp, getApps as getFirebaseApps } from "firebase/app";
import {
  getFirestore as getClientFirestore,
  initializeFirestore as initClientFirestore,
  doc as fsDoc,
  getDoc as fsGetDoc,
  getDocs as fsGetDocs,
  setDoc as fsSetDoc,
  updateDoc as fsUpdateDoc,
  deleteDoc as fsDeleteDoc,
  collection as fsCollection,
  setLogLevel as fsSetLogLevel,
  type Firestore
} from "firebase/firestore";

// Evita ruido en consola por reconexiones transitorias de streams gRPC (ej. RST_STREAM code 2) en entornos con proxy HTTP/2
fsSetLogLevel("error");

const MP_ACCESS_TOKEN = String(process.env.MP_ACCESS_TOKEN || "").trim();
const MP_PUBLIC_KEY = String(process.env.MP_PUBLIC_KEY || "").trim();
const FIREBASE_DB_ID = String(
  process.env.VITE_FIREBASE_DATABASE_ID || "ai-studio-0ab67065-d540-4c86-b17b-1d8afa81874c"
).trim();

let serverDb: Firestore | null = null;
try {
  const apiKey = process.env.VITE_FIREBASE_API_KEY;
  const projectId = process.env.VITE_FIREBASE_PROJECT_ID;
  const appId = process.env.VITE_FIREBASE_APP_ID;
  if (apiKey && projectId && appId) {
    const existing = getFirebaseApps().find((a) => a.name === "ficert-server-mp");
    const appInstance =
      existing ||
      initFirebaseApp(
        {
          apiKey,
          authDomain: `${projectId}.firebaseapp.com`,
          projectId,
          storageBucket: `${projectId}.firebasestorage.app`,
          appId,
        },
        "ficert-server-mp"
      );
    const targetDbId =
      FIREBASE_DB_ID && FIREBASE_DB_ID !== "(default)"
        ? FIREBASE_DB_ID
        : "ai-studio-0ab67065-d540-4c86-b17b-1d8afa81874c";
    try {
      serverDb = initClientFirestore(
        appInstance,
        { ignoreUndefinedProperties: true },
        targetDbId
      );
    } catch {
      serverDb = getClientFirestore(appInstance, targetDbId);
    }
  }
} catch (err) {
  console.warn("[SERVER] Firestore opcional no disponible en backend:", err);
}

async function sincronizarConfiguracionMercadoPago() {
  if (!serverDb || !MP_ACCESS_TOKEN) return;
  try {
    const docDefaultRef = fsDoc(serverDb, "config", "DEFAULT");
    const snapDefault = await fsGetDoc(docDefaultRef);
    const existingDefaultData = snapDefault.exists() ? snapDefault.data() : {};

    await fsSetDoc(
      docDefaultRef,
      {
        mpAccessToken: MP_ACCESS_TOKEN,
        ...(MP_PUBLIC_KEY ? { mpPublicKey: MP_PUBLIC_KEY } : {}),
        clabeSoporte: existingDefaultData?.clabeSoporte || existingDefaultData?.clabeInterbancaria || "646180123456789012",
      },
      { merge: true }
    );
  } catch (err) {
    console.warn("Advertencia sincronizando credenciales MP en Firestore (config/DEFAULT):", err);
  }
}

async function resolverMpToken(headerToken?: string | string[], idRepa?: string): Promise<string> {
  const fromHeader = String(Array.isArray(headerToken) ? headerToken[0] : headerToken || "").trim();
  if (fromHeader) return fromHeader;
  if (MP_ACCESS_TOKEN) return MP_ACCESS_TOKEN;
  if (serverDb) {
    const candidatos: Array<[string, string]> = [
      ["config", "DEFAULT"],
      ["config", "soporte"],
      ["configuracion", "soporte"],
    ];

    for (const [col, docId] of candidatos) {
      try {
        const snap = await fsGetDoc(fsDoc(serverDb, col, docId));
        if (snap.exists()) {
          const d = snap.data() || {};
          const tok = String(d.mpAccessToken || d.accessToken || d.mercadopago_token || d.tokenMP || d.MP_ACCESS_TOKEN || "").trim();
          if (tok) return tok;
        }
      } catch {}
    }
  }
  return "";
}

async function buscarDocPedidoServidor(pedidoId: string) {
  if (!serverDb || !pedidoId) return null;
  const directRef = fsDoc(serverDb, "Pedidos", pedidoId);
  try {
    const directSnap = await fsGetDoc(directRef);
    if (directSnap.exists()) {
      return { ref: directRef, id: directSnap.id, data: directSnap.data() || {} };
    }
  } catch {}

  try {
    const targetUpper = pedidoId.toUpperCase().trim();
    const allSnap = await fsGetDocs(fsCollection(serverDb, "Pedidos"));
    for (const d of allSnap.docs) {
      const data = d.data() || {};
      const idVal = String(data.ID || data.id || data.NGUIA || data.nguia || "").toUpperCase().trim();
      if (d.id.toUpperCase().trim() === targetUpper || idVal === targetUpper) {
        return { ref: d.ref, id: d.id, data };
      }
    }
  } catch {}
  return null;
}

const MEXICO_TZ = "America/Mexico_City";

function obtenerPartesFechaMexico(dateInput: Date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: MEXICO_TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(dateInput);

  const get = (type: string) => parts.find((p) => p.type === type)?.value || "00";
  const year = get("year");
  const month = get("month");
  const day = get("day");
  const hour = parseInt(get("hour"), 10) || 0;
  const minute = parseInt(get("minute"), 10) || 0;
  return {
    year,
    month,
    day,
    hour,
    minute,
    isoDate: `${year}-${month}-${day}`,
    ddmmaaaa: `${day}/${month}/${year}`,
  };
}

function restarUnDiaISO(isoDate: string): string {
  const base = new Date(`${isoDate}T12:00:00Z`);
  if (isNaN(base.getTime())) return isoDate;
  const prev = new Date(base.getTime() - 24 * 60 * 60 * 1000);
  return prev.toISOString().slice(0, 10);
}

function isoADDMMAAAA(isoDate: string): string {
  const [y, m, d] = String(isoDate || "").split("-");
  if (!y || !m || !d) return isoDate;
  return `${d}/${m}/${y}`;
}

function parsearFechaAISO_Mexico(val: any): string {
  if (!val) return "";
  if (typeof val === "object" && typeof val.toDate === "function") {
    return obtenerPartesFechaMexico(val.toDate()).isoDate;
  }
  if (typeof val === "object" && typeof val.seconds === "number") {
    return obtenerPartesFechaMexico(new Date(val.seconds * 1000)).isoDate;
  }
  const s = String(val).trim();
  if (!s) return "";

  const mIsoDateOnly = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (mIsoDateOnly) {
    return `${mIsoDateOnly[1]}-${mIsoDateOnly[2].padStart(2, "0")}-${mIsoDateOnly[3].padStart(2, "0")}`;
  }

  // ISO completo con hora/zona horaria (ej. 2026-12-02T01:30:00.000Z -> fecha local CDMX)
  if (/^\d{4}-\d{2}-\d{2}T/.test(s)) {
    const dt = new Date(s);
    if (!isNaN(dt.getTime())) {
      return obtenerPartesFechaMexico(dt).isoDate;
    }
  }

  // DD/MM/AAAA o D/M/AAAA (opcionalmente seguido de hora)
  const mLat = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})(?:\s+.*)?$/);
  if (mLat) {
    const d = mLat[1].padStart(2, "0");
    const m = mLat[2].padStart(2, "0");
    let y = mLat[3];
    if (y.length === 2) y = `20${y}`;
    return `${y}-${m}-${d}`;
  }

  const parsed = new Date(s);
  if (!isNaN(parsed.getTime())) {
    return obtenerPartesFechaMexico(parsed).isoDate;
  }
  return "";
}

function normalizarUpperObj(raw: Record<string, any>): Record<string, any> {
  const up: Record<string, any> = {};
  for (const [k, v] of Object.entries(raw || {})) {
    up[String(k).toUpperCase().trim()] = v;
  }
  return up;
}

function numSeguro(val: any): number {
  if (val === undefined || val === null || val === "") return 0;
  const n = parseFloat(String(val).replace(/[^0-9.-]+/g, ""));
  return isNaN(n) ? 0 : n;
}

function obtenerCuentaXPagarSrv(up: Record<string, any>, raw: Record<string, any>): number {
  const cxpRaw = up.CUENTA_X_PAGAR ?? raw.CUENTA_X_PAGAR ?? raw.cuenta_x_pagar ?? raw.cuentaXPagar;
  if (cxpRaw !== undefined && cxpRaw !== null && String(cxpRaw).trim() !== "") {
    return Math.max(0, numSeguro(cxpRaw));
  }
  const mpRaw = up.MONTO_PAQUETE ?? raw.MONTO_PAQUETE ?? raw.monto_paquete;
  if (mpRaw !== undefined && mpRaw !== null && String(mpRaw).trim() !== "") {
    return Math.max(0, numSeguro(mpRaw));
  }
  const cobro = numSeguro(up.A_COBRAR ?? up.ACOBRAR ?? raw.A_COBRAR ?? raw.acobrar);
  const flete = numSeguro(up.PRECIO_TOTAL ?? up.PRECIO_SERVICIO ?? up.MONTO_PAGO ?? raw.PRECIO_TOTAL ?? raw.precio_total);
  const pagado = numSeguro(up.MONTO_PAGADO ?? raw.MONTO_PAGADO ?? raw.monto_pagado);
  return Math.max(0, Math.round((cobro - flete + pagado) * 100) / 100);
}

function obtenerCuentaXCobrarSrv(up: Record<string, any>, raw: Record<string, any>): number {
  const cxcRaw = up.CUENTA_X_COBRAR ?? up.CUENTAS_X_COBRAR ?? raw.CUENTA_X_COBRAR ?? raw.CUENTAS_X_COBRAR ?? raw.cuenta_x_cobrar ?? raw.cuentas_x_cobrar;
  if (cxcRaw !== undefined && cxcRaw !== null && String(cxcRaw).trim() !== "") {
    return Math.max(0, numSeguro(cxcRaw));
  }
  const cobro = numSeguro(up.A_COBRAR ?? up.ACOBRAR ?? raw.A_COBRAR ?? raw.acobrar);
  const flete = numSeguro(up.PRECIO_TOTAL ?? up.PRECIO_SERVICIO ?? up.MONTO_PAGO ?? raw.PRECIO_TOTAL ?? raw.precio_total);
  const pagado = numSeguro(up.MONTO_PAGADO ?? raw.MONTO_PAGADO ?? raw.monto_pagado);
  const res = Math.round((cobro - flete + pagado) * 100) / 100;
  return res < 0 ? Math.round(Math.abs(res) * 100) / 100 : 0;
}

function estaLiquidadoSrv(up: Record<string, any>, raw: Record<string, any>, cxp: number, cxc: number): boolean {
  const liqRaw = up.LIQUIDADO_A_USUARIO ?? raw.LIQUIDADO_A_USUARIO ?? raw.liquidado_a_usuario;
  if (liqRaw === true || String(liqRaw).toLowerCase().trim() === "true") return true;
  if (liqRaw === false || String(liqRaw).toLowerCase().trim() === "false") return false;
  const est = String(up.ESTADO_CUENTAS_POR_PAGAR ?? raw.ESTADO_CUENTAS_POR_PAGAR ?? raw.estado_cuentas_por_pagar ?? "").toUpperCase().trim();
  if (est === "PAGADO") return true;
  return !(cxp > 0) && !(cxc > 0);
}

function limpiarSegmentoDocId(texto: string): string {
  return String(texto || "")
    .replace(/[\/\\#?*\[\]]+/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

let corteServidorEnProceso = false;

let ultimoCorteConfirmadoISO = "";

async function ejecutarCorteDiaServidor(opciones: {
  fechaISO?: string;
  reiniciarContadores?: boolean;
  forzar?: boolean;
} = {}) {
  if (!serverDb) {
    return { ok: false, motivo: "Firestore de servidor no configurado" };
  }
  if (corteServidorEnProceso) {
    return { ok: false, motivo: "Corte ya en ejecución" };
  }
  corteServidorEnProceso = true;

  try {
    const ahoraMx = obtenerPartesFechaMexico(new Date());
    const fechaObjetivoISO = opciones.fechaISO || restarUnDiaISO(ahoraMx.isoDate);
    const fechaReporte = isoADDMMAAAA(fechaObjetivoISO);
    const reiniciar = opciones.reiniciarContadores !== false;

    if (!opciones.forzar) {
      if (ultimoCorteConfirmadoISO && ultimoCorteConfirmadoISO >= fechaObjetivoISO) {
        return {
          ok: true,
          yaEjecutado: true,
          fechaISO: fechaObjetivoISO,
          fechaReporte,
        };
      }
      try {
        const ctrlSnap = await fsGetDoc(fsDoc(serverDb, "config", "DEFAULT"));
        let ultimoCorteGuardado = ctrlSnap.exists() ? String((ctrlSnap.data() || {}).ultimoCorteISO || "") : "";
        if (!ultimoCorteGuardado) {
          try {
            const legacyRef = fsDoc(serverDb, "config", "ULTIMO_CORTE_DIA");
            const legacySnap = await fsGetDoc(legacyRef);
            if (legacySnap.exists()) {
              const legacyData = legacySnap.data() || {};
              ultimoCorteGuardado = String(legacyData.ultimoCorteISO || "");
              if (ultimoCorteGuardado) {
                await fsSetDoc(fsDoc(serverDb, "config", "DEFAULT"), legacyData, { merge: true });
              }
              await fsDeleteDoc(legacyRef).catch(() => {});
            }
          } catch {}
        }
        if (ultimoCorteGuardado) {
          ultimoCorteConfirmadoISO = ultimoCorteGuardado;
        }
        if (ultimoCorteGuardado >= fechaObjetivoISO) {
          return {
            ok: true,
            yaEjecutado: true,
            fechaISO: fechaObjetivoISO,
            fechaReporte,
          };
        }
      } catch {}
    }

    const [pedidosSnap, repaSnap] = await Promise.all([
      fsGetDocs(fsCollection(serverDb, "Pedidos")),
      fsGetDocs(fsCollection(serverDb, "REPARTIDORES")),
    ]);

    const nombreRepaPorId = new Map<string, string>();
    repaSnap.docs.forEach((rDoc) => {
      const rRaw = rDoc.data() || {};
      const rUp = normalizarUpperObj(rRaw);
      const idR = String(rRaw.REPA_ID ?? rRaw.ID_REPA ?? rUp.REPA_ID ?? rUp.ID_REPA ?? rDoc.id ?? "").toUpperCase().trim();
      const nomR = String(rRaw.REPA_NOMBRE ?? rRaw.NOMBRE ?? rRaw.nombre ?? rUp.REPA_NOMBRE ?? rUp.NOMBRE ?? idR ?? rDoc.id).trim();
      if (idR) nombreRepaPorId.set(idR, nomR);
      nombreRepaPorId.set(String(rDoc.id).toUpperCase().trim(), nomR);
    });

    type RepaStats = { id: string; nombre: string; envios: number };
    type GrupoRepDia = {
      nombreUsuario: string;
      telefonoUsuario: string;
      enviosProgramadosHoy: number;
      enviosEnRecoleccion: number;
      enviosRecolectados: number;
      enviosEntregados: number;
      dineroEntregadoPedidos: number;
      dineroEntregadoPorFolio: Map<string, number>;
      totalCobradoMercancia: number;
      totalFletesCobrados: number;
      fletesPagadosRecoleccion: number;
      cxpPendiente: number;
      cxcPendiente: number;
      repartidoresMap: Map<string, RepaStats>;
      idRepartidorPrincipal: string;
      nombreRepartidorPrincipal: string;
      ultimoFolioPedidos: string;
      ultimoMetodoPedidos: string;
      ultimaRefPedidos: string;
    };

    const limpiarTel10Srv = (val: any): string => {
      const digits = String(val || "").replace(/\D/g, "");
      if (digits.length >= 10) return digits.slice(-10);
      return "";
    };

    const construirResumenTextoSrv = (repData: Record<string, any>): string => {
      const fechaTxt = String(repData.FECHA_REPORTE || repData.FECHA_ISO || "").trim();
      const usuarioTxt = String(repData.NOMBRE_USUARIO || "Usuario").trim();
      const repaArr = Array.isArray(repData.REPARTIDORES_RECOLECTARON) ? repData.REPARTIDORES_RECOLECTARON : [];
      const repaLista = repaArr.length > 0
        ? repaArr.map((r: any) => `${r.nombre || r.id}${r.envios ? ` (${r.envios})` : ""}`).join(", ")
        : String(repData.NOMBRE_REPARTIDOR || repData.ID_REPARTIDOR || "Por asignar").trim();
      const pagosHist = Array.isArray(repData.HISTORIAL_PAGOS_USUARIO) ? repData.HISTORIAL_PAGOS_USUARIO : [];
      const lineas = [
        `*REPORTE DIARIO - ${usuarioTxt}*`,
        `Fecha: ${fechaTxt}`,
        `Repartidor(es): ${repaLista}`,
        `--------------------------------`,
        `Envíos programados: ${Number(repData.ENVIOS_PROGRAMADOS || 0)}`,
        `En recolección: ${Number(repData.ENVIOS_EN_RECOLECCION || 0)}`,
        `Recolectados: ${Number(repData.ENVIOS_RECOLECTADOS || 0)}`,
        `Entregados hoy: ${Number(repData.ENVIOS_ENTREGADOS || 0)}`,
        `--------------------------------`,
        `Total cobrado entregas: $${Number(repData.TOTAL_COBRADO_MERCANCIA || 0).toFixed(2)}`,
        `Fletes del día: $${Number(repData.TOTAL_FLETES_COBRADOS || 0).toFixed(2)}`,
      ];
      if (Number(repData.FLETES_PAGADOS_RECOLECCION || 0) > 0) {
        lineas.push(`Fletes pagados al recolectar: $${Number(repData.FLETES_PAGADOS_RECOLECCION || 0).toFixed(2)}`);
      }
      lineas.push(`Dinero ya entregado al usuario: $${Number(repData.DINERO_ENTREGADO || 0).toFixed(2)}`);
      if (pagosHist.length > 0) {
        lineas.push(`Entregas de dinero registradas:`);
        pagosHist.forEach((p: any, idx: number) => {
          const met = String(p.metodo || "EFECTIVO").toUpperCase() === "TRANSFERENCIA" ? "Transferencia" : "Efectivo";
          const refTxt = p.referencia ? ` (Ref: ${p.referencia})` : "";
          const folioTxt = p.folio ? ` [${p.folio}]` : "";
          lineas.push(`  ${idx + 1}. $${Number(p.monto || 0).toFixed(2)} por ${met}${refTxt}${folioTxt}`);
        });
      }
      lineas.push(`--------------------------------`);
      const sobre = Number(repData.DINERO_EN_SOBRE || 0);
      const debeVal = Number(repData.DEBE || 0);
      if (sobre > 0) {
        lineas.push(`*DINERO PENDIENTE EN SOBRE: $${sobre.toFixed(2)}*`);
      } else if (debeVal > 0) {
        lineas.push(`*SALDO PENDIENTE POR COBRAR AL USUARIO: -$${debeVal.toFixed(2)}*`);
      } else {
        lineas.push(`*SALDO EN SOBRE AL CORTE: $0.00 (Al corriente)*`);
      }
      return lineas.join("\n");
    };

    const grupos = new Map<string, GrupoRepDia>();
    const entregasHoyPorRepa = new Map<string, number>();

    const ensureGrupo = (nombreUsuarioRaw: string): GrupoRepDia => {
      const nombreLimpio = String(nombreUsuarioRaw || "Sin Remitente").trim() || "Sin Remitente";
      const key = nombreLimpio.toUpperCase().trim();
      let g = grupos.get(key);
      if (!g) {
        g = {
          nombreUsuario: nombreLimpio,
          telefonoUsuario: "",
          enviosProgramadosHoy: 0,
          enviosEnRecoleccion: 0,
          enviosRecolectados: 0,
          enviosEntregados: 0,
          dineroEntregadoPedidos: 0,
          dineroEntregadoPorFolio: new Map<string, number>(),
          totalCobradoMercancia: 0,
          totalFletesCobrados: 0,
          fletesPagadosRecoleccion: 0,
          cxpPendiente: 0,
          cxcPendiente: 0,
          repartidoresMap: new Map<string, RepaStats>(),
          idRepartidorPrincipal: "",
          nombreRepartidorPrincipal: "",
          ultimoFolioPedidos: "",
          ultimoMetodoPedidos: "",
          ultimaRefPedidos: "",
        };
        grupos.set(key, g);
      }
      return g;
    };

    pedidosSnap.forEach((docSnap) => {
      const raw = docSnap.data() || {};
      const up = normalizarUpperObj(raw);

      const nombreUsuario = String(
        raw.REMITENTE ?? raw.remitente ?? raw.ENVIA ?? raw.envia ?? raw.NOMBRE_REMITENTE ?? raw.nombreRemitente ??
        up.REMITENTE ?? up.ENVIA ?? up.NOMBRE_REMITENTE ?? up.CLIENTE ?? up.ORIGEN ?? "Sin Remitente"
      ).trim() || "Sin Remitente";

      const estado = String(up.ESTADO ?? "").toUpperCase().trim();
      const idRepaRecolecto = String(
        up.ID_REPA_RECOLECTO ?? raw.ID_REPA_RECOLECTO ?? up.ID_MENSAJERO ?? up.REPA_ID ?? up.ID_REPA ?? raw.idMensajero ?? raw.id_repa ?? ""
      ).trim();
      const idRepaEntrega = String(
        up.ID_MENSAJERO ?? up.REPA_ID ?? up.ID_REPA ?? raw.idMensajero ?? raw.id_repa ?? idRepaRecolecto ?? ""
      ).trim();
      const nombreRepaRecPedido = String(
        raw.NOMBRE_REPA_RECOLECTO ?? up.NOMBRE_REPA_RECOLECTO ??
        (idRepaRecolecto ? (nombreRepaPorId.get(idRepaRecolecto.toUpperCase().trim()) || "") : "")
      ).trim();

      const telPed = limpiarTel10Srv(
        up.WHATSAPP_USUARIO ?? up.TEL_REMITENTE ?? up.TELEFONO_REMITENTE ?? up.TELEFONO_ENVIA ??
        up.TELEFONO_ORIGEN ?? up.TELEFONO_USUARIO ?? raw.WHATSAPP_USUARIO ?? raw.TEL_REMITENTE
      );

      const fechaEnrISO = parsearFechaAISO_Mexico(
        up.FECHA_ENRUTADO_ISO ?? raw.FECHA_ENRUTADO_ISO ?? up.FECHA_PASO_RECOLECCION_ISO ?? raw.FECHA_PASO_RECOLECCION_ISO ?? ""
      );
      const fechaEntISO = parsearFechaAISO_Mexico(
        up.FECHA_ENT ?? raw.FECHA_ENT ?? up.FECHA_ENTREGA ?? raw.FECHA_ENTREGA ?? ""
      );
      const esEstadoEnRec = ["EN RECOLECCION", "EN_RECOLECCION", "RECOLECCION"].includes(estado);
      const esEstadoProg = ["PROGRAMADO", "PROGRAMADA", "PROGRAMADOS", "PROGRAMADAS"].includes(estado);
      const esSinRecolectar = esEstadoEnRec || esEstadoProg;
      const fechaRecISO = parsearFechaAISO_Mexico(
        up.FECHA_RECOLECCION_ISO ?? raw.FECHA_RECOLECCION_ISO ?? up.FECHA_RECOLECCION ?? raw.FECHA_RECOLECCION ?? up.FECHA_REC ?? raw.FECHA_REC ?? ""
      ) || (!esSinRecolectar && estado !== "CANCELADO" && fechaEntISO === fechaObjetivoISO ? fechaObjetivoISO : "");

      const fechaLiqISO = parsearFechaAISO_Mexico(
        up.FECHA_LIQUIDACION_ISO ?? raw.FECHA_LIQUIDACION_ISO ?? up.FECHA_LIQUIDACION_CXP ?? raw.FECHA_LIQUIDACION_CXP ?? up.FECHA_LIQUIDACION ?? raw.FECHA_LIQUIDACION ?? up.FECHA_ULTIMO_ABONO_CXP ?? ""
      );

      // Conteo real de entregas del día ACTUAL (para reiniciar REPA_ENVIOS_DIA sin borrar entregas ya hechas después de medianoche)
      if (estado === "ENTREGADO" && fechaEntISO === ahoraMx.isoDate && idRepaEntrega && idRepaEntrega !== "SIN_ASIGNAR") {
        const repKey = idRepaEntrega.toUpperCase();
        entregasHoyPorRepa.set(repKey, (entregasHoyPorRepa.get(repKey) || 0) + 1);
      }

      const cxp = obtenerCuentaXPagarSrv(up, raw);
      const cxc = obtenerCuentaXCobrarSrv(up, raw);
      const yaLiquidado = estaLiquidadoSrv(up, raw, cxp, cxc);

      const esDeFechaObjetivo = (
        fechaEnrISO === fechaObjetivoISO ||
        fechaRecISO === fechaObjetivoISO ||
        fechaEntISO === fechaObjetivoISO ||
        fechaLiqISO === fechaObjetivoISO ||
        (fechaObjetivoISO === ahoraMx.isoDate && esEstadoEnRec) ||
        (estado === "ENTREGADO" && !yaLiquidado && (!fechaEntISO || fechaEntISO <= fechaObjetivoISO) && (cxp > 0 || cxc > 0))
      );
      if (!esDeFechaObjetivo) return;

      const g = ensureGrupo(nombreUsuario);
      if (!g.telefonoUsuario && telPed) g.telefonoUsuario = telPed;

      if (estado !== "CANCELADO" && (fechaEnrISO === fechaObjetivoISO || fechaRecISO === fechaObjetivoISO || fechaEntISO === fechaObjetivoISO || (fechaObjetivoISO === ahoraMx.isoDate && esEstadoEnRec))) {
        g.enviosProgramadosHoy += 1;
      }
      if (estado !== "CANCELADO" && (esEstadoEnRec || (fechaObjetivoISO === ahoraMx.isoDate && esEstadoProg && fechaEnrISO === fechaObjetivoISO))) {
        g.enviosEnRecoleccion += 1;
      }

      // 1. Recolecciones de la fecha objetivo
      if (estado !== "CANCELADO" && !esSinRecolectar && fechaRecISO === fechaObjetivoISO) {
        g.enviosRecolectados += 1;
        if (idRepaRecolecto && idRepaRecolecto !== "SIN_ASIGNAR") {
          const rKey = idRepaRecolecto.toUpperCase().trim();
          const prevR = g.repartidoresMap.get(rKey) || {
            id: idRepaRecolecto,
            nombre: nombreRepaRecPedido || nombreRepaPorId.get(rKey) || idRepaRecolecto,
            envios: 0,
          };
          prevR.envios += 1;
          g.repartidoresMap.set(rKey, prevR);
          g.idRepartidorPrincipal = idRepaRecolecto;
          g.nombreRepartidorPrincipal = prevR.nombre;
        }
      }

      // 2. Entregas de la fecha objetivo
      if (estado === "ENTREGADO" && fechaEntISO === fechaObjetivoISO) {
        const aCobrar = numSeguro(up.A_COBRAR ?? up.ACOBRAR ?? up.COBRO ?? raw.acobrar ?? raw.a_cobrar);
        const flete = numSeguro(up.PRECIO_TOTAL ?? up.PRECIO_SERVICIO ?? up.MONTO_PAGO ?? up.COSTO_ENVIO ?? up.FLETE ?? raw.precio_total ?? raw.costo_envio);
        const pagadoRecoleccion = numSeguro(up.MONTO_PAGADO ?? raw.MONTO_PAGADO ?? raw.monto_pagado);

        g.enviosEntregados += 1;
        g.totalCobradoMercancia += aCobrar;
        g.totalFletesCobrados += flete;
        g.fletesPagadosRecoleccion += pagadoRecoleccion;

        if (!g.idRepartidorPrincipal && idRepaEntrega && idRepaEntrega !== "SIN_ASIGNAR") {
          g.idRepartidorPrincipal = idRepaEntrega;
          g.nombreRepartidorPrincipal = nombreRepaPorId.get(idRepaEntrega.toUpperCase().trim()) || idRepaEntrega;
        }
      }

      // 3. Dinero entregado al usuario en la fecha objetivo
      if (estado === "ENTREGADO" && fechaLiqISO === fechaObjetivoISO) {
        const pagadoCxp = numSeguro(up.MONTO_PAGADO_CXP ?? raw.MONTO_PAGADO_CXP ?? raw.monto_pagado_cxp);
        const cobradoCxc = numSeguro(up.MONTO_COBRADO_CXC ?? raw.MONTO_COBRADO_CXC ?? raw.monto_cobrado_cxc);
        const netoEntregado = Math.max(0, Math.round((pagadoCxp - cobradoCxc) * 100) / 100);
        if (netoEntregado > 0) {
          g.dineroEntregadoPedidos += netoEntregado;
          const folP = String(raw.FOLIO_LIQUIDACION ?? up.FOLIO_LIQUIDACION ?? "").trim();
          if (folP) {
            g.dineroEntregadoPorFolio.set(folP, (g.dineroEntregadoPorFolio.get(folP) || 0) + netoEntregado);
            g.ultimoFolioPedidos = folP;
            g.ultimoMetodoPedidos = String(raw.METODO_LIQUIDACION ?? up.METODO_LIQUIDACION ?? "").trim();
            g.ultimaRefPedidos = String(raw.REFERENCIA_LIQUIDACION ?? up.REFERENCIA_LIQUIDACION ?? "").trim();
          }
        }
      }

      // 4. Saldo pendiente en sobre / debe al cierre de la fecha objetivo
      if (estado === "ENTREGADO" && !yaLiquidado && (!fechaEntISO || fechaEntISO <= fechaObjetivoISO) && (cxp > 0 || cxc > 0)) {
        const pagadoParcialCxp = numSeguro(up.MONTO_PAGADO_CXP ?? raw.MONTO_PAGADO_CXP ?? raw.monto_pagado_cxp);
        const pendCxp = Math.max(0, cxp - pagadoParcialCxp);
        g.cxpPendiente += pendCxp;
        g.cxcPendiente += cxc;
        if (!g.idRepartidorPrincipal && idRepaEntrega && idRepaEntrega !== "SIN_ASIGNAR") {
          g.idRepartidorPrincipal = idRepaEntrega;
          g.nombreRepartidorPrincipal = nombreRepaPorId.get(idRepaEntrega.toUpperCase().trim()) || idRepaEntrega;
        }
      }
    });

    let documentosEscritos = 0;
    let totalEntregadosCorte = 0;
    const ahoraIsoSrv = new Date().toISOString();

    for (const g of grupos.values()) {
      const docId = `${fechaObjetivoISO}_${limpiarSegmentoDocId(g.nombreUsuario)}`;
      const docRef = fsDoc(serverDb, "REP_DIA", docId);
      let prev: Record<string, any> = {};
      try {
        const prevSnap = await fsGetDoc(docRef);
        if (prevSnap.exists()) prev = prevSnap.data() || {};
      } catch {}

      const historialPagos = Array.isArray(prev.HISTORIAL_PAGOS_USUARIO) ? prev.HISTORIAL_PAGOS_USUARIO : [];
      let dineroEntregadoFinal = 0;
      if (historialPagos.length > 0) {
        dineroEntregadoFinal = historialPagos.reduce((acc: number, p: any) => acc + (parseFloat(p.monto) || 0), 0);
        const foliosEnHist = new Set(historialPagos.map((p: any) => String(p.folio || "").trim()).filter(Boolean));
        let sumaConFolioEnHist = 0;
        g.dineroEntregadoPorFolio.forEach((m, fol) => {
          if (foliosEnHist.has(fol)) sumaConFolioEnHist += m;
        });
        const extraSinHist = Math.max(0, g.dineroEntregadoPedidos - sumaConFolioEnHist);
        if (extraSinHist > 0.01 && g.dineroEntregadoPedidos > dineroEntregadoFinal) {
          dineroEntregadoFinal = g.dineroEntregadoPedidos;
        }
      } else {
        dineroEntregadoFinal = g.dineroEntregadoPedidos;
      }
      dineroEntregadoFinal = Math.round(dineroEntregadoFinal * 100) / 100;

      const saldoSobreNeto = Math.round((g.cxpPendiente - g.cxcPendiente) * 100) / 100;
      const dineroEnSobre = saldoSobreNeto > 0 ? saldoSobreNeto : 0;
      const debe = saldoSobreNeto < 0 ? Math.abs(saldoSobreNeto) : 0;

      const repartidoresLista = Array.from(g.repartidoresMap.values());
      if (repartidoresLista.length === 0 && Array.isArray(prev.REPARTIDORES_RECOLECTARON) && prev.REPARTIDORES_RECOLECTARON.length > 0) {
        prev.REPARTIDORES_RECOLECTARON.forEach((r: any) => repartidoresLista.push(r));
      }

      const idRepaFinal = g.idRepartidorPrincipal || String(prev.ID_REPARTIDOR || "").trim() || "SIN_ASIGNAR";
      const nombreRepaFinal = g.nombreRepartidorPrincipal ||
        String(prev.NOMBRE_REPARTIDOR || "").trim() ||
        nombreRepaPorId.get(idRepaFinal.toUpperCase().trim()) ||
        (idRepaFinal !== "SIN_ASIGNAR" ? idRepaFinal : "Sin asignar");

      const enviosProgramadosFinal = Math.max(
        Number(prev.ENVIOS_PROGRAMADOS || 0),
        g.enviosProgramadosHoy,
        g.enviosRecolectados + g.enviosEnRecoleccion
      );

      const etapaActual = fechaObjetivoISO < ahoraMx.isoDate
        ? "CERRADO"
        : (dineroEntregadoFinal > 0 ? "CON_PAGOS" : (g.enviosEntregados > 0 ? "ENTREGANDO" : (g.enviosRecolectados > 0 ? "RECOLECTADO" : "EN_RECOLECCION")));

      const ultimoPago = historialPagos.length > 0 ? historialPagos[historialPagos.length - 1] : null;

      const payload: Record<string, any> = {
        ID_INFORME: `${g.nombreUsuario}_${fechaReporte}`,
        FECHA_ISO: fechaObjetivoISO,
        FECHA_REPORTE: fechaReporte,
        NOMBRE_USUARIO: g.nombreUsuario,
        TELEFONO_USUARIO: g.telefonoUsuario || String(prev.TELEFONO_USUARIO || "").trim(),
        ID_REPARTIDOR: idRepaFinal,
        NOMBRE_REPARTIDOR: nombreRepaFinal,
        REPARTIDORES_RECOLECTARON: repartidoresLista,
        ENVIOS_PROGRAMADOS: enviosProgramadosFinal,
        ENVIOS_EN_RECOLECCION: g.enviosEnRecoleccion,
        ENVIOS_RECOLECTADOS: g.enviosRecolectados,
        ENVIOS_ENTREGADOS: g.enviosEntregados,
        DINERO_ENTREGADO: dineroEntregadoFinal,
        TOTAL_COBRADO_MERCANCIA: Math.round(g.totalCobradoMercancia * 100) / 100,
        TOTAL_FLETES_COBRADOS: Math.round(g.totalFletesCobrados * 100) / 100,
        FLETES_PAGADOS_RECOLECCION: Math.round(g.fletesPagadosRecoleccion * 100) / 100,
        DEBE: Math.round(debe * 100) / 100,
        DINERO_EN_SOBRE: Math.round(dineroEnSobre * 100) / 100,
        HISTORIAL_PAGOS_USUARIO: historialPagos,
        ULTIMO_PAGO_FOLIO: ultimoPago ? (ultimoPago.folio || "") : (g.ultimoFolioPedidos || String(prev.ULTIMO_PAGO_FOLIO || "")),
        ULTIMO_PAGO_MONTO: ultimoPago ? Number(ultimoPago.monto || 0) : Number(prev.ULTIMO_PAGO_MONTO || 0),
        ULTIMO_PAGO_METODO: ultimoPago ? (ultimoPago.metodo || "EFECTIVO") : (g.ultimoMetodoPedidos || String(prev.ULTIMO_PAGO_METODO || "")),
        ULTIMO_PAGO_REFERENCIA: ultimoPago ? (ultimoPago.referencia || "") : (g.ultimaRefPedidos || String(prev.ULTIMO_PAGO_REFERENCIA || "")),
        ULTIMA_ENTREGA_DINERO_ISO: ultimoPago ? String(prev.ULTIMA_ENTREGA_DINERO_ISO || ahoraIsoSrv) : String(prev.ULTIMA_ENTREGA_DINERO_ISO || ""),
        ETAPA_ACTUAL: etapaActual,
        ACTUALIZADO_EN_ISO: ahoraIsoSrv,
      };
      payload.RESUMEN_TEXTO = construirResumenTextoSrv(payload);

      await fsSetDoc(docRef, payload, { merge: true });
      documentosEscritos++;
      totalEntregadosCorte += g.enviosEntregados;
    }

    if (reiniciar) {
      for (const rDoc of repaSnap.docs) {
        const rData = rDoc.data() || {};
        const rUp = normalizarUpperObj(rData);
        const idRepaDoc = String(rUp.REPA_ID ?? rUp.ID_REPA ?? rDoc.id ?? "").toUpperCase().trim();
        const conteoHoy = entregasHoyPorRepa.get(idRepaDoc) ?? entregasHoyPorRepa.get(String(rDoc.id).toUpperCase().trim()) ?? 0;
        await fsSetDoc(
          rDoc.ref,
          {
            REPA_ENVIOS_DIA: conteoHoy,
            repa_envios_dia: conteoHoy,
          },
          { merge: true }
        );
      }
    }

    await fsSetDoc(
      fsDoc(serverDb, "config", "DEFAULT"),
      {
        ultimoCorteISO: fechaObjetivoISO,
        fechaReporte,
        zonaHoraria: MEXICO_TZ,
        ejecutadoEnISO: new Date().toISOString(),
        totalDocumentos: documentosEscritos,
        totalEnviosEntregados: totalEntregadosCorte,
      },
      { merge: true }
    );
    await fsDeleteDoc(fsDoc(serverDb, "config", "ULTIMO_CORTE_DIA")).catch(() => {});
    ultimoCorteConfirmadoISO = fechaObjetivoISO;

    console.log(`✅ [REP_DIA] Corte ${fechaObjetivoISO} (${fechaReporte}) completado: ${documentosEscritos} documentos.`);
    return {
      ok: true,
      yaEjecutado: false,
      fechaISO: fechaObjetivoISO,
      fechaReporte,
      documentosEscritos,
      totalEnviosEntregados: totalEntregadosCorte,
    };
  } catch (err: any) {
    console.error("❌ [REP_DIA] Error ejecutando corte en servidor:", err);
    return { ok: false, error: err?.message || "Error ejecutando corte" };
  } finally {
    corteServidorEnProceso = false;
  }
}

function programarCorteAutomaticoServidor() {
  if (!serverDb) return;
  const verificarCorteNocturno = async () => {
    try {
      const ahoraMx = obtenerPartesFechaMexico(new Date());
      const ayerMxISO = restarUnDiaISO(ahoraMx.isoDate);
      await ejecutarCorteDiaServidor({
        fechaISO: ayerMxISO,
        reiniciarContadores: true,
        forzar: false,
      });
    } catch (err) {
      console.warn("⚠️ [REP_DIA] Aviso en verificación nocturna:", err);
    }
  };

  setTimeout(() => {
    verificarCorteNocturno();
  }, 5000);
  setInterval(verificarCorteNocturno, 60 * 1000);
}

async function startServer() {
  const app = express();
  const PORT = Number(process.env.PORT) || 3000;

  // Configure body parsers for handling incoming POST forms and JSON
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));

  sincronizarConfiguracionMercadoPago();
  programarCorteAutomaticoServidor();

  app.get("/api/corte-dia/estado", async (_req, res) => {
    try {
      const ahoraMx = obtenerPartesFechaMexico(new Date());
      let ultimoCorte = null;
      if (serverDb) {
        const snap = await fsGetDoc(fsDoc(serverDb, "config", "DEFAULT"));
        if (snap.exists()) {
          const d = snap.data() || {};
          if (d.ultimoCorteISO || d.fechaReporte) {
            ultimoCorte = {
              ultimoCorteISO: d.ultimoCorteISO || null,
              fechaReporte: d.fechaReporte || null,
              zonaHoraria: d.zonaHoraria || MEXICO_TZ,
              ejecutadoEnISO: d.ejecutadoEnISO || null,
              totalDocumentos: d.totalDocumentos ?? 0,
              totalEnviosEntregados: d.totalEnviosEntregados ?? 0,
            };
          }
        }
      }
      res.json({ ok: true, ahoraMexico: ahoraMx, ultimoCorte });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || "Error" });
    }
  });

  app.post("/api/corte-dia/ejecutar", async (req, res) => {
    try {
      const fechaISO = req.body?.fechaISO ? String(req.body.fechaISO).trim() : undefined;
      const reiniciarContadores = req.body?.reiniciarContadores !== false;
      const forzar = Boolean(req.body?.forzar);
      const resultado = await ejecutarCorteDiaServidor({ fechaISO, reiniciarContadores, forzar });
      res.json(resultado);
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || "Error" });
    }
  });

  // API router / Proxy for Sheets
  app.all("/api/sheets", async (req, res) => {
    // Set forwarding headers
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");

    if (req.method === "OPTIONS") {
      return res.sendStatus(204);
    }

    try {
      const targetUrl = "https://script.google.com/macros/s/AKfycbx_aBWgPzdKEWqiEFSuzyYZ95Lvc23ijU8dNqy8eckShQfL1oryFGKx1fIOThhFlXEs/exec";
      const url = new URL(targetUrl);

      // Merge current query parameters
      for (const [key, val] of Object.entries(req.query)) {
        if (val !== undefined) {
          url.searchParams.set(key, String(val));
        }
      }

      // Merge body parameters
      if (req.body && typeof req.body === "object" && !Buffer.isBuffer(req.body)) {
        for (const [key, val] of Object.entries(req.body)) {
          if (val !== undefined) {
            url.searchParams.set(key, String(val));
          }
        }
      }

      const currentMethod = req.method;
      let currentHeaders: Record<string, string> = {
        "Accept": "application/json",
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) ServerProxy/1.0",
      };
      let currentBody: any = undefined;

      if (currentMethod !== "GET" && currentMethod !== "HEAD") {
        const contentType = req.headers["content-type"] || "";
        if (contentType.includes("application/json")) {
          currentBody = JSON.stringify(req.body);
          currentHeaders["Content-Type"] = "application/json";
        } else {
          // Default to application/x-www-form-urlencoded
          const params = new URLSearchParams();
          if (req.body && typeof req.body === "object") {
            for (const [key, val] of Object.entries(req.body)) {
              params.append(key, String(val));
            }
          }
          currentBody = params.toString();
          currentHeaders["Content-Type"] = "application/x-www-form-urlencoded";
        }
      }

      const finalUrl = url.toString();
      console.log(`[PROXY] Forwarding ${currentMethod} request to Google Apps Script: ${finalUrl}`);

      const response = await fetch(finalUrl, {
        method: currentMethod,
        headers: currentHeaders,
        body: currentBody,
        redirect: "follow", // Native Node fetch handles 302/303 redirect seamlessly!
      });

      console.log(`[PROXY] Final target returned status: ${response.status}`);
      const responseText = await response.text();

      // Set forwarding headers
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type");

      // Attempt parsing response as JSON, fallback to plain text if structured differently
      try {
        const json = JSON.parse(responseText);
        res.status(response.status).json(json);
      } catch {
        res.status(response.status).send(responseText);
      }
    } catch (error: any) {
      console.error("[CORS Proxy Error]", error);
      res.status(500).json({ success: false, message: "Internal proxy server error: " + error.message });
    }
  });

  // Webhook GET (Health check)
  app.get("/api/mercadopago/webhook", (_req, res) => {
    res.json({
      status: "online",
      service: "Mercado Pago Webhook Listener",
      timestamp: new Date().toISOString(),
    });
  });

  // Webhook POST: recibe notificaciones IPN / Webhooks de Mercado Pago
  app.post("/api/mercadopago/webhook", async (req, res) => {
    try {
      const body = req.body || {};
      const query = req.query || {};
      const fullPayloadStr = JSON.stringify(body) + " " + JSON.stringify(query);

      let pedidoId = String(
        query.pedidoId ||
          body.pedidoId ||
          body.external_reference ||
          body.data?.external_reference ||
          body.additional_info?.external_reference ||
          body.description ||
          body.concept ||
          ""
      ).trim();

      const paymentId = String(body.data?.id || body.id || query.id || query["data.id"] || "").trim();
      const action = String(body.action || body.type || query.topic || "").trim();
      const statusParam = String(body.status || query.status || "").toLowerCase().trim();

      let pagoAprobado = statusParam === "approved" || statusParam === "pagado";
      const idRepaWebhook = String(query.idRepa || body.idRepa || "").trim();
      const accessToken = await resolverMpToken(req.headers["x-mp-token"], idRepaWebhook);

      if (paymentId && accessToken) {
        try {
          const mpRes = await fetch(`https://api.mercadopago.com/v1/payments/${paymentId}`, {
            headers: { Authorization: `Bearer ${accessToken}` },
          });
          if (mpRes.ok) {
            const mpData: any = await mpRes.json();
            if (mpData.status === "approved" || mpData.status_detail === "accredited") {
              pagoAprobado = true;
            }
            if (mpData.external_reference) {
              pedidoId = String(mpData.external_reference).trim();
            } else if (mpData.description) {
              const descMatch = String(mpData.description).match(/\d{3,8}/);
              if (descMatch) pedidoId = descMatch[0];
            }
          }
        } catch (mpErr) {
          console.warn("Error consultando API de Mercado Pago:", mpErr);
        }
      }

      if (
        statusParam === "approved" ||
        statusParam === "pagado" ||
        action.includes("approved") ||
        body.testApproved === true ||
        action.includes("payment")
      ) {
        pagoAprobado = true;
      }

      if (!pedidoId) {
        const matchFolio = fullPayloadStr.match(/(?:#|folio|pedido|ref)?\s*(\d{3,8})/i);
        if (matchFolio) pedidoId = matchFolio[1];
      }

      if (pedidoId && pagoAprobado && serverDb) {
        const found = await buscarDocPedidoServidor(pedidoId);
        if (found) {
          await fsUpdateDoc(found.ref, {
            ESTADO_PAGO_PAQUETE: "PAGADO",
            METODO_PAGO: "DIMO",
            FECHA_PAGO: new Date().toISOString(),
            MP_PAYMENT_ID: paymentId || `DIMO_${Date.now()}`,
            MP_STATUS: "approved",
          });
        }
      }

      res.status(200).json({ status: "success", received: true, pedidoId, pagoAprobado });
    } catch (error: any) {
      res.status(500).json({ error: error?.message || "Internal Server Error" });
    }
  });

  // Verificación de pagos CLABE / SPEI vía Mercado Pago y conciliación con Pedidos / RegistroPagosMP
  app.all("/api/mercadopago/verificar-pago", async (req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, x-mp-token");

    if (req.method === "OPTIONS") {
      return res.sendStatus(204);
    }

    try {
      const pedidoId = String(req.query.pedidoId || req.body?.pedidoId || "").trim();
      if (!pedidoId) {
        return res.status(400).json({ error: "pedidoId requerido" });
      }

      let foundPedido: { ref: any; id: string; data: any } | null = null;
      const pagosUsados = new Set<string>();

      const rawPagosUsados = req.query.pagosUsados || req.body?.pagosUsados;
      if (Array.isArray(rawPagosUsados)) {
        rawPagosUsados.forEach((id) => id && pagosUsados.add(String(id)));
      } else if (typeof rawPagosUsados === "string" && rawPagosUsados.trim()) {
        rawPagosUsados.split(",").forEach((id) => id.trim() && pagosUsados.add(id.trim()));
      }

      if (serverDb) {
        foundPedido = await buscarDocPedidoServidor(pedidoId);
        if (foundPedido) {
          const estPago = String(
            foundPedido.data?.ESTADO_PAGO_PAQUETE ||
              foundPedido.data?.ESTADO_PAGO ||
              foundPedido.data?.estadoPago ||
              ""
          )
            .toUpperCase()
            .trim();
          if (estPago === "PAGADO") {
            return res.json({
              pagado: true,
              status: "approved",
              pedidoId,
              paymentId: foundPedido.data?.MP_PAYMENT_ID || null,
              metodo: foundPedido.data?.MP_METODO_PAGO || foundPedido.data?.METODO_PAGO || "SPEI",
            });
          }
        }

        try {
          const pedidosSnap = await fsGetDocs(fsCollection(serverDb, "Pedidos"));
          pedidosSnap.forEach((d) => {
            const pData = d.data() || {};
            const mpId = pData?.MP_PAYMENT_ID;
            if (mpId && d.id !== (foundPedido?.id || pedidoId)) {
              pagosUsados.add(String(mpId));
            }
          });
        } catch {}
      }

      const idRepaSolicitado = String(
        req.query.idRepa ||
          req.body?.idRepa ||
          foundPedido?.data?.ID_REPA ||
          foundPedido?.data?.REPA_ID ||
          foundPedido?.data?.idMensajero ||
          ""
      ).trim();
      const accessToken = await resolverMpToken(req.headers["x-mp-token"], idRepaSolicitado);
      if (!accessToken) {
        return res.status(200).json({ ok: false, pagado: false, pedidoId, sinToken: true });
      }

      const pedData = foundPedido?.data || {};
      const montoACobrar = Number(pedData.A_COBRAR ?? pedData.ACOBRAR ?? 0) || 0;
      const montoPrecio = Number(pedData.PRECIO_TOTAL ?? pedData.PRECIO_SERVICIO ?? pedData.PRECIO ?? pedData.TOTAL ?? 0) || 0;
      const montoQuery = Number(req.query.monto || req.body?.monto || 0) || 0;
      const montoEsperado = montoQuery > 0 ? montoQuery : (montoACobrar > 0 ? montoACobrar : montoPrecio);

      let fechaCreacionMs = Number(pedData.FECHA_CREACION_MS || 0);
      if (!fechaCreacionMs && pedData.FECHA_CREACION) fechaCreacionMs = new Date(pedData.FECHA_CREACION).getTime();
      if (!fechaCreacionMs && pedData.FECHA_COTIZACION) fechaCreacionMs = new Date(pedData.FECHA_COTIZACION).getTime();
      if (!fechaCreacionMs && (req.query.fechaCreacionMs || req.body?.fechaCreacionMs)) {
        fechaCreacionMs = Number(req.query.fechaCreacionMs || req.body?.fechaCreacionMs);
      }
      if (!fechaCreacionMs || isNaN(fechaCreacionMs)) {
        fechaCreacionMs = Date.now() - 30 * 60 * 1000;
      }

      const mpRes = await fetch(
        "https://api.mercadopago.com/v1/payments/search?sort=date_created&criteria=desc&limit=25",
        {
          method: "GET",
          headers: {
            Authorization: `Bearer ${accessToken}`,
            Accept: "application/json",
          },
        }
      );

      if (!mpRes.ok) {
        const errText = await mpRes.text().catch(() => "");
        return res.status(200).json({
          ok: false,
          pagado: false,
          pedidoId,
          status: mpRes.status,
          error: errText.slice(0, 200),
        });
      }

      const mpData: any = await mpRes.json();
      const results: any[] = Array.isArray(mpData?.results) ? mpData.results : [];

      // Registrar pagos consultados en RegistroPagosMP si hay Firestore en servidor
      if (serverDb) {
        for (const p of results) {
          try {
            await fsSetDoc(
              fsDoc(serverDb, "RegistroPagosMP", String(p.id)),
              {
                id_pago_mp: String(p.id),
                monto: Number(p.transaction_amount || 0),
                fecha_creacion: p.date_created || null,
                fecha_aprobacion: p.date_approved || null,
                status: p.status || null,
                status_detail: p.status_detail || null,
                operacion: p.operation_type || null,
                metodo: p.payment_method_id || null,
                tipo_pago: p.payment_type_id || null,
                descripcion: p.description || null,
                referencia_externa: p.external_reference || null,
                pagador_nombre: p.payer?.first_name || "",
                pagador_apellido: p.payer?.last_name || "",
                pagador_email: p.payer?.email || "",
                pagador_id: p.payer?.id || "",
                raw_json: JSON.stringify(p),
                consultado_en: new Date().toISOString(),
              },
              { merge: true }
            );
          } catch {}
        }
      }

      const pedidoIdUpper = pedidoId.toUpperCase();
      const soloDigitosId = pedidoIdUpper.replace(/[^A-Z0-9]/g, "");

      const match = results.find((p: any) => {
        if (!p) return false;
        const statusOk = p.status === "approved" || p.status_detail === "accredited";
        if (!statusOk) return false;
        if (pagosUsados.has(String(p.id))) return false;

        const pagoDateMs = new Date(p.date_approved || p.date_created).getTime();
        const esPosteriorACreacion = !isNaN(pagoDateMs) && pagoDateMs >= fechaCreacionMs - 60000;
        if (!esPosteriorACreacion) return false;

        const fullText = `${p.external_reference || ""} ${p.description || ""} ${p.statement_descriptor || ""} ${JSON.stringify(p.additional_info || "")}`;
        const fullTextUpper = fullText.toUpperCase();
        if (
          fullTextUpper.includes(pedidoIdUpper) ||
          (soloDigitosId.length >= 3 && fullTextUpper.replace(/[^A-Z0-9]/g, "").includes(soloDigitosId))
        ) {
          return true;
        }

        const montoPago = Number(p.transaction_amount || 0);
        const esMismoMonto = montoEsperado > 0 && Math.abs(montoPago - montoEsperado) <= 2;
        const esTransferencia =
          p.operation_type === "money_transfer" ||
          p.operation_type === "account_fund" ||
          p.payment_type_id === "bank_transfer" ||
          p.payment_type_id === "account_money" ||
          !p.description;

        return esMismoMonto && esTransferencia;
      });

      if (match) {
        const metodo = match.payment_method_id === "clabe" ? "SPEI" : "DIMO";
        if (serverDb && foundPedido) {
          try {
            await fsUpdateDoc(foundPedido.ref, {
              ESTADO_PAGO_PAQUETE: "PAGADO",
              METODO_PAGO: "TRANSFERENCIA",
              MP_METODO_PAGO: metodo,
              FECHA_PAGO: new Date().toISOString(),
              MP_PAYMENT_ID: String(match.id),
              MP_STATUS: "approved",
            });
            await fsSetDoc(
              fsDoc(serverDb, "RegistroPagosMP", String(match.id)),
              {
                pedido_asociado: pedidoId,
                fecha_asociacion: new Date().toISOString(),
              },
              { merge: true }
            );
          } catch {}
        }

        return res.json({
          ok: true,
          pagado: true,
          status: "approved",
          pedidoId,
          paymentId: match.id,
          metodo,
          match: {
            id: match.id,
            status: match.status,
            status_detail: match.status_detail,
            transaction_amount: match.transaction_amount,
            date_created: match.date_created,
            date_approved: match.date_approved,
            operation_type: match.operation_type,
            payment_method_id: match.payment_method_id,
            payment_type_id: match.payment_type_id,
            description: match.description,
            external_reference: match.external_reference,
            payer: match.payer || null,
          },
        });
      }

      return res.json({ ok: true, pagado: false, pedidoId });
    } catch (error: any) {
      console.error("[Mercado Pago Verificar Error]", error);
      return res.status(200).json({ ok: false, pagado: false, message: error?.message || "Error" });
    }
  });

  // Serve static files and handle Vite development middleware
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`[SERVER] Full-stack proxy server listening at http://0.0.0.0:${PORT}`);
  });
}

startServer();
