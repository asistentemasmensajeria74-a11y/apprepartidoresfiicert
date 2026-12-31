/**
 * ====================================================================
 * MOTOR JAVASCRIPT: AUTENTICACIÓN Y SESIÓN DE REPARTIDORES
 * ====================================================================
 */

import { initializeApp, getApps } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-app.js";
import { getFirestore, collection, getDocs, doc, getDoc, setDoc, updateDoc } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js";

let repartidorLogueado = null;

// Obtener o inicializar la app de Firebase
function getFirestoreDbAsync() {
    let app = getApps().find(a => a.name === 'ficert-app') || getApps()[0];
    if (!app) {
        const firebaseConfig = {
            apiKey: window.VITE_FIREBASE_API_KEY || "",
            authDomain: window.VITE_FIREBASE_AUTH_DOMAIN || "",
            projectId: window.VITE_FIREBASE_PROJECT_ID || "",
            storageBucket: window.VITE_FIREBASE_STORAGE_BUCKET || "",
            messagingSenderId: window.VITE_FIREBASE_MESSAGING_SENDER_ID || "",
            appId: window.VITE_FIREBASE_APP_ID || ""
        };
        app = initializeApp(firebaseConfig, 'ficert-app');
    }
    const db = getFirestore(app);
    return { app, db };
}

// Obtener colecciones normalizadas en mayúsculas/minúsculas
async function getRawCollectionNormalized(collectionName) {
    const { db } = getFirestoreDbAsync();
    const colRef = collection(db, collectionName);
    const snapshot = await getDocs(colRef);
    const results = [];
    
    snapshot.forEach(docSnap => {
        const data = docSnap.data();
        const upperData = {};
        Object.keys(data).forEach(key => {
            upperData[key.toUpperCase()] = data[key];
        });
        results.push({
            id: docSnap.id,
            dataRaw: data,
            dataUpper: upperData
        });
    });
    return results;
}

// Devuelve el REPA_ID activo
window.obtenerIdRepaLogueadoFirestore = async function() {
    if (!repartidorLogueado) return null;
    
    if (repartidorLogueado.REPA_ID) {
        return repartidorLogueado.REPA_ID;
    }
    
    try {
        const repartidoresDocs = await getRawCollectionNormalized("REPARTIDORES");
        const matchedRef = repartidoresDocs.find(d => 
            String(d.id).trim() === String(repartidorLogueado.id).trim() ||
            String(d.dataRaw.REPA_CORREO || '').toLowerCase().trim() === String(repartidorLogueado.REPA_CORREO || '').toLowerCase().trim()
        );
        if (matchedRef) {
            const dataRaw = matchedRef.dataRaw || {};
            const dbIdRepa = (dataRaw.REPA_ID || matchedRef.id || '').toString().trim();
            if (dbIdRepa) {
                repartidorLogueado.REPA_ID = dbIdRepa;
                localStorage.setItem('estado_repartidor_activo', JSON.stringify(repartidorLogueado));
                return dbIdRepa;
            }
        }
    } catch (error) {
        console.error("Error al obtener REPA_ID desde Firestore:", error);
    }
    return repartidorLogueado.id;
};

// Verificar la sesión guardada en localStorage
window.verificarSesionRepartidor = function() {
    const sesionStr = localStorage.getItem('estado_repartidor_activo');
    const pantalla = document.getElementById('pantallaLogin');
    
    if (sesionStr) {
        try {
            repartidorLogueado = JSON.parse(sesionStr);
            console.log("👤 Sesión de repartidor recuperada:", repartidorLogueado);
            
            if (pantalla) {
                pantalla.style.transition = "opacity 0.4s ease";
                pantalla.style.opacity = "0";
                setTimeout(() => {
                    pantalla.style.display = "none";
                }, 400);
            }
            actualizarUiConRepartidorLogueado();
            
        } catch (e) {
            console.error("Error parseando sesión de repartidor:", e);
            localStorage.removeItem('estado_repartidor_activo');
            repartidorLogueado = null;
            if (pantalla) pantalla.style.display = "flex";
        }
    } else {
        repartidorLogueado = null;
        if (pantalla) {
            pantalla.style.opacity = "1";
            pantalla.style.display = "flex";
        }
        
        const emailInput = document.getElementById('loginEmail');
        const passInput = document.getElementById('loginPassword');
        if (emailInput) emailInput.value = '';
        if (passInput) passInput.value = '';
        
        const errorDiv = document.getElementById('loginErrorMsg');
        if (errorDiv) errorDiv.style.display = 'none';

        actualizarUiConRepartidorLogueado();
    }
};

function actualizarUiConRepartidorLogueado() {
    const caja = document.getElementById('cajaSesionRepartidor');
    const nombreS = document.getElementById('repartidorNombre');
    const correoS = document.getElementById('repartidorCorreo');
    const rutaS = document.getElementById('repartidorRutaBadge');
    const inicialesS = document.getElementById('repartidorIniciales');

    if (repartidorLogueado) {
        if (caja) caja.style.display = "flex";
        if (nombreS) nombreS.textContent = repartidorLogueado.NOMBRE || 'Repartidor';
        if (correoS) correoS.textContent = repartidorLogueado.REPA_CORREO || '';
        if (rutaS) rutaS.textContent = `Ruta ${repartidorLogueado.REPA_RUTA || '1'}`;
        if (inicialesS) {
            const nombre = repartidorLogueado.NOMBRE || 'R';
            inicialesS.textContent = nombre.charAt(0).toUpperCase();
        }
        sincronizarSwitchDisponibilidad();
    } else {
        if (caja) caja.style.display = "none";
    }
}

// Ejecutar Login
window.ejecutarLoginRepartidor = async function() {
    const btn = document.getElementById('btnSumitLogin');
    const errorDiv = document.getElementById('loginErrorMsg');
    const emailInput = document.getElementById('loginEmail');
    const passInput = document.getElementById('loginPassword');
    
    if (!emailInput || !passInput) return;

    const enteredEmail = emailInput.value.trim().toLowerCase();
    const enteredPassword = passInput.value.trim();
    
    if (!enteredEmail || !enteredPassword) {
        if (errorDiv) {
            errorDiv.textContent = "⚠️ Por favor ingresa el correo y la contraseña.";
            errorDiv.style.display = "block";
        }
        return;
    }

    try {
        if (btn) {
            btn.disabled = true;
            btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Verificando alta...';
        }
        if (errorDiv) errorDiv.style.display = "none";

        const repartidoresDocs = await getRawCollectionNormalized("REPARTIDORES");

        let matchedDoc = null;
        let repaCorreo = '';
        let repaRuta = '1';
        let repaNombre = 'Repartidor';
        let repaId = '';
        let userFoundOnly = false;
        let foundName = '';

        for (const docObj of repartidoresDocs) {
            const raw = docObj.dataRaw || {};

            const correo = String(raw.REPA_CORREO || '').toLowerCase().trim();
            const telefono = String(raw.REPA_TELEFONO || '').trim().toLowerCase();
            const idRepa = String(raw.REPA_ID || docObj.id || '').trim().toLowerCase();

            const coincideUsuario = (enteredEmail === correo || enteredEmail === telefono || enteredEmail === idRepa);

            if (coincideUsuario) {
                userFoundOnly = true;
                foundName = raw.REPA_NOMBRE || docObj.id;

                const contraGuardada = String(raw.REPA_CONTRASEÑA !== undefined ? raw.REPA_CONTRASEÑA : '').trim();

                if (contraGuardada === enteredPassword) {
                    matchedDoc = docObj;
                    repaCorreo = raw.REPA_CORREO || enteredEmail;
                    repaRuta = String(raw.REPA_RUTA || '1').trim();
                    repaNombre = String(raw.REPA_NOMBRE || 'Repartidor').trim();
                    repaId = String(raw.REPA_ID || docObj.id).trim();
                    break;
                }
            }
        }

        if (matchedDoc) {
            console.log(`✅ Acceso concedido para: ${repaNombre}, Ruta asignada: ${repaRuta}`);
            
            const infoSesion = {
                id: matchedDoc.id,
                REPA_ID: repaId,
                REPA_CORREO: repaCorreo,
                REPA_RUTA: repaRuta,
                REPA_NOMBRE: repaNombre,
                REPA_ESTADO: "DISPONIBLE"
            };
            
            localStorage.setItem('estado_repartidor_activo', JSON.stringify(infoSesion));
            
            // Actualizar REPA_ESTADO a "DISPONIBLE" estrictamente en REPARTIDORES
            try {
                const { db } = getFirestoreDbAsync();
                const docRef = doc(db, "REPARTIDORES", matchedDoc.id);
                await setDoc(docRef, { REPA_ESTADO: "DISPONIBLE" }, { merge: true });
            } catch (errEstado) {
                console.error("❌ Error actualizando REPA_ESTADO:", errEstado);
            }

            passInput.value = "";
            window.verificarSesionRepartidor();
            
        } else {
            if (errorDiv) {
                if (userFoundOnly) {
                    errorDiv.textContent = `⚠️ Contraseña incorrecta para el usuario '${foundName}'.`;
                } else {
                    errorDiv.textContent = `⚠️ El usuario o correo '${enteredEmail}' no se encuentra registrado en REPARTIDORES.`;
                }
                errorDiv.style.display = "block";
            }
        }
    } catch (error) {
        console.error("Error en ejecutarLoginRepartidor:", error);
        if (errorDiv) {
            errorDiv.textContent = "❌ Error de conexión: " + error.message;
            errorDiv.style.display = "block";
        }
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = '<span>Ingresar al Sistema</span> <i class="fas fa-sign-in-alt"></i>';
        }
    }
};

// Cerrar sesión
window.logoutRepartidor = async function() {
    if (repartidorLogueado && repartidorLogueado.id) {
        try {
            const { db } = getFirestoreDbAsync();
            const docRef = doc(db, "REPARTIDORES", repartidorLogueado.id);
            await setDoc(docRef, { REPA_ESTADO: "INACTIVO" }, { merge: true });
        } catch (errEstado) {
            console.error("❌ Error actualizando REPA_ESTADO en logout:", errEstado);
        }
    }

    localStorage.removeItem('estado_repartidor_activo');
    repartidorLogueado = null;
    window.verificarSesionRepartidor();
};

async function sincronizarSwitchDisponibilidad() {
    if (!repartidorLogueado) return;
    try {
        const { db } = getFirestoreDbAsync();
        const docRef = doc(db, "REPARTIDORES", repartidorLogueado.id);
        const docSnap = await getDoc(docRef);
        if (docSnap.exists()) {
            const data = docSnap.data();
            const estado = String(data.REPA_ESTADO || 'DISPONIBLE').toUpperCase().trim();
            
            const indicator = document.getElementById('indicatorEstadoRepartidor');
            const txt = document.getElementById('txtEstadoRepartidor');
            
            if (indicator) {
                indicator.style.color = (estado === 'DISPONIBLE') ? '#2ecc71' : '#e74c3c';
            }
            if (txt) {
                txt.innerHTML = `<i class="fas fa-circle" id="indicatorEstadoRepartidor" style="color: ${(estado === 'DISPONIBLE') ? '#2ecc71' : '#e74c3c'}; font-size: 10px;"></i> ${estado === 'DISPONIBLE' ? 'Disponible' : 'Inactivo'}`;
            }
        }
    } catch (error) {
        console.warn("Error al sincronizar disponibilidad:", error);
    }  
}

// Configurar función global y botón toggle de mostrar/ocultar contraseña
window.toggleLoginPasswordVisibilidad = function(event) {
    if (event) {
        event.preventDefault();
        event.stopPropagation();
    }
    const passInput = document.getElementById('loginPassword');
    const icon = document.getElementById('toggleLoginPasswordIcon') || document.getElementById('toggleLoginPasswordBtn');
    const btn = document.getElementById('toggleLoginPasswordBtn');
    if (!passInput) return;

    const isPass = passInput.type === 'password';
    passInput.type = isPass ? 'text' : 'password';
    if (icon) {
        if (isPass) {
            icon.classList.remove('fa-eye');
            icon.classList.add('fa-eye-slash');
        } else {
            icon.classList.remove('fa-eye-slash');
            icon.classList.add('fa-eye');
        }
    }
    if (btn) {
        btn.style.color = isPass ? '#FF7300' : '#8B5A2B';
    }
};

document.addEventListener('DOMContentLoaded', () => {
    const toggleBtn = document.getElementById('toggleLoginPasswordBtn');
    if (toggleBtn && !toggleBtn._listenerAttached) {
        toggleBtn._listenerAttached = true;
        toggleBtn.addEventListener('click', window.toggleLoginPasswordVisibilidad);
    }
});

// Auto-verificación de sesión al iniciar
try {
    window.verificarSesionRepartidor();
} catch(e) {}
