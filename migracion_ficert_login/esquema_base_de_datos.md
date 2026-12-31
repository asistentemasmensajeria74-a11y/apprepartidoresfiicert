# 🗄️ Esquema de Base de Datos en Firestore (Ficert Suite)

Para que el Inicio de Sesión de Repartidor y la Base de Datos Ficert funcionen correctamente en el nuevo proyecto, debes contar con las siguientes colecciones en Firestore con sus respectivos campos.

---

## 1. Colección `REPARTIDORES`
Almacena los datos del personal de entregas para validar el acceso al sistema. **Regla estricta:** Todos los campos de esta colección llevan el prefijo `REPA_` seguido del nombre en mayúsculas.

| Campo | Tipo | Descripción | Ejemplo |
|---|---|---|---|
| `REPA_ID` | String / Number | Identificador único del repartidor | `"1"` o `"REPA-01"` |
| `REPA_CORREO` | String | Correo electrónico de acceso del repartidor | `contratista@correo.com` |
| `REPA_CONTRASEÑA` | String | Contraseña de acceso en texto plano | `123456` |
| `REPA_NOMBRE` | String | Nombre completo del repartidor | `JUAN PÉREZ` |
| `REPA_TELEFONO` | String | Teléfono de contacto | `5512345678` |
| `REPA_RUTA` | String / Number | Número de la ruta asignada | `1` |
| `REPA_ESTADO` | String | Estado operativo actual | `"DISPONIBLE"` / `"INACTIVO"` |
| `REPA_MONEDERO` | Number | Saldo acumulado en la billetera del repartidor | `450.00` |
| `REPA_COMISION` | Number | Porcentaje o monto de comisión por entrega | `15` |
| `REPA_ULTIMO_GPS` | String | Coordenadas de última ubicación reportada | `"19.4326, -99.1332"` |
| `REPA_ULTIMA_CONEXION` | String | Fecha y hora de último reporte de conexión | `"22/09/2026, 10:30:00"` |

---

## 2. Colección `COMISIONES`
Registra el historial de comisiones generadas por cada envío entregado.

| Campo | Tipo | Descripción | Ejemplo |
|---|---|---|---|
| `ID_COMISIONES` | String | ID autonumérico o identificador | `"COM-10024"` |
| `ID_ENV_COM` | String | ID o NGUIA del envío entregado | `"10024"` |
| `ID_REPA_COM` | String / Number | ID del repartidor que entregó | `1` |
| `PAGO_COM` | Number | Valor de la comisión calculada | `45.00` |
| `ESTADO_COM` | String | Estado del pago de la comisión | `"PENDIENTE"` / `"PAGADO"` |

---

## 3. Colección `Division_Finanzas`
Registra el desglose financiero porcentual por cada envío entregado (calculado a partir del campo `EXTRA` de `RUTA` o de los importes de `Pedidos`).

| Campo | Tipo | Descripción | Ejemplo |
|---|---|---|---|
| `ID_FINANZAS` | String | Identificador único con prefijo FIN | `"FIN-97855"` / `"FIN-EXP-2237"` |
| `ID_ENVIO_FIN` | String / Number | ID o NGUIA del envío entregado | `97855` / `"EXP-2237"` |
| `REPARTIDOR` | Number | Monto asignado al repartidor (`EXTRA * pctRepartidor`) | `64.00` |
| `GANANCIA_PLATFORMA` | Number | Ganancia de la plataforma (`EXTRA * pctGanancia`) | `8.00` |
| `GASTOS_OPERATIVOS` | Number | Gastos operativos o garantía (`EXTRA * pctGarantia`) | `4.00` |
| `IMPUESTOS` | Number | Retención de impuestos (`EXTRA * pctImpuestos`) | `1.60` |
| `TENOLOGIA` | Number | Fondo de tecnología / infraestructura (`EXTRA * pctTecnologia`) | `1.60` |
| `PASARELAS` | Number | Comisión de pasarelas de pago (`EXTRA * pctPasarelas`) | `0.80` |
| `PROTECCION_PAQUETE` | Number | Monto de seguro o protección de paquete | `0` / `20.00` |

---

## 4. Colección `Pedidos`
Registra los pedidos y solicitudes activas asignadas a repartidores.

| Campo | Tipo | Descripción | Ejemplo |
|---|---|---|---|
| `nguia` / `NGUIA` | String | Número de guía único | `"10024"` |
| `nombreDestinatario` | String | Nombre de quien recibe | `"PEDRO LÓPEZ"` |
| `direccion` | String | Dirección de entrega | `"CALLE HIDALGO 123"` |
| `estado` | String | Estado del pedido | `"ACEPTADO"`, `"EN RUTA"`, `"ENTREGADO"` |
| `idMensajero` | String | ID del repartidor asignado | `"1"` |
| `total` / `PRECIO` | Number | Cobro al cliente | `250.00` |
| `PORCENTAJE_REPA` | Number | Ganancia o comisión por la entrega a sumar al monedero | `50.00` |

---

## 4. Colecciones Auxiliares Atendidas por B.D. Ficert (Botón Naranja)
El visor de Base de Datos Ficert lee y edita automáticamente las siguientes colecciones:
- `CAPTURA`: Registros crudos de entrada de paquetes.
- `RUTA`: Secuencia de entrega de rutas activas.
- `REP_DIA`: Resumen diario por repartidor.
- `USUARIOS` / `Usuarios_Seguridad`: Gestión de accesos administrativos.
- `Tarifas`: Lista de costos y zonas.
