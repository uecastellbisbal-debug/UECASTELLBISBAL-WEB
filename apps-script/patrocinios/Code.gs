/* ============================================================
   PATROCINIOS Y COLABORACIONES — UE Castellbisbal
   ------------------------------------------------------------
   Apps Script que hace de "servidor" para la página
   patrocinio.html. Vive dentro de un Google Sheet del club y usa
   carpetas de Google Drive para guardar contratos y facturas.

   Qué hace:
   - GET  ?accion=ofertas  -> devuelve las ofertas activas (pestaña
     "Ofertas") para que la web las pinte.
   - POST (JSON en texto plano) -> recibe la solicitud de una empresa:
       1. la valida (oferta activa, importe mínimo, CIF, correo...)
       2. la apunta en la pestaña "Solicitudes" con una referencia
       3. crea su carpeta en Drive: <raíz>/<temporada>/<REF> - <Empresa>
       4. genera el contrato en PDF, lo guarda en la carpeta y se lo
          manda por correo a la empresa (con copia al club)
       5. devuelve a la web las instrucciones de pago por Bizum
   - Cuando el tesorero cambia el Estado de una fila a "Pagado":
       * patrocinio -> se emite la factura (numeración correlativa);
       * donación   -> se emite el recibo de la donación, y además la
                       factura solo si el donante la ha solicitado.
     Se guardan en la carpeta y se envían por correo. También desde
     el menú "Patrocinios > Emitir recibo / factura de la fila".
   - Las donaciones no generan contrato: no tienen contraprestación.
   - Plazo de pago (donaciones y patrocinios con dinero): 1 semana
     (PLAZO_PAGO_HORAS). Un
     disparador cada 15 minutos (revisarPagosYPlazos):
       1. lee los correos del banco en Gmail y, si encuentra un Bizum
          con la referencia y el importe de una solicitud, la marca
          como "Pagado" (y se emite el recibo / la factura);
       2. manda 3 recordatorios en la semana, a los días 2, 4 y 6
          (RECORDATORIOS_DIAS);
       3. pasado el plazo sin pago, la marca "Caducado" (el acuerdo
          queda sin efecto) y avisa a la empresa y al club.
     Las filas nunca se borran: si un pago llega tarde, se marca
     "Pagado" a mano y se factura igual.

   Instalación: ver README.md de esta misma carpeta.
   ============================================================ */

const HOJA_OFERTAS = "Ofertas";
const HOJA_SOLICITUDES = "Solicitudes";
const HOJA_CONFIG = "Config";

const COLUMNAS_OFERTAS = [
  "id", "activa", "via", "nivel", "nombre", "tipo", "importe_minimo",
  "descripcion", "contraprestaciones", "orden"
];

const COLUMNAS_SOLICITUDES = [
  "Referencia", "Fecha solicitud", "Temporada", "Oferta", "Nivel", "Vía",
  "Tipo de aportación", "Empresa / razón social", "CIF / NIF", "Dirección fiscal",
  "Código postal", "Población", "Representante", "DNI representante", "Cargo",
  "Correo", "Teléfono", "Importe económico (€)", "IVA (€)", "Total a pagar (€)",
  "Aportación en especie", "Valor estimado especie (€)", "Comentarios",
  "Aceptación contrato", "Estado", "Fecha pago", "Nº factura",
  "Carpeta", "Contrato PDF", "Factura PDF", "Notas internas",
  "Factura solicitada", "Nº recibo", "Recibo PDF",
  "Límite de pago", "Recordatorios enviados"
];

const ESTADOS = [
  "Contrato enviado",
  "Recibo enviado",
  "Pendiente de pago",
  "Caducado",
  "Pagado",
  "Facturado",
  "Especie entregada",
  "Cancelado"
];

const CONFIG_POR_DEFECTO = [
  ["TEMPORADA", "2027/28", "Temporada que se ofrece en la web"],
  ["CLUB_NOMBRE", "Unió Esportiva Castellbisbal", "Nombre legal del club (sale en contrato y factura)"],
  ["CLUB_CIF", "G59390211", ""],
  ["CLUB_DIRECCION", "", "Dirección fiscal completa del club (obligatoria en la factura)"],
  ["CLUB_REPRESENTANTE", "Javier Arjona Criado", "Quien firma por el club"],
  ["CLUB_CARGO", "Presidente", "Cargo de quien firma por el club"],
  ["CLUB_EMAIL", "", "Correo del club: recibe copia de todo y es el remitente de respuesta"],
  ["BIZUM_TELEFONO", "", "Teléfono Bizum del club donde se paga"],
  ["IBAN", "", "Opcional: IBAN del club como alternativa a Bizum"],
  ["PLAZO_PAGO_HORAS", "168", "Horas para pagar desde el envío del formulario (168 = 1 semana). Pasado el plazo, la solicitud caduca"],
  ["RECORDATORIOS_DIAS", "2,4,6", "Días después del envío en que se recuerda el pago pendiente (2,4,6 = 3 recordatorios en la semana). Vacío = sin recordatorios"],
  ["BANCO_REMITENTE", "", "Correo desde el que el banco avisa de cada Bizum recibido (p. ej. avisos@banco.es). Vacío = sin detección automática"],
  ["BANCO_BUSQUEDA_EXTRA", "", "Opcional: filtro extra de Gmail para esos correos, p. ej. subject:(Bizum recibido)"],
  ["IVA_PORCENTAJE", "21", "IVA aplicado a la parte económica. Confirmar con el gestor del club"],
  ["SERIE_FACTURA", "PAT27-", "Prefijo de la numeración de facturas"],
  ["SERIE_RECIBO", "DON27-", "Prefijo de la numeración de recibos de donación"],
  ["ULTIMO_NUMERO_RECIBO", "0", "Lo actualiza el script. No tocar salvo para corregir"],
  ["DONACION_IVA_PORCENTAJE", "0", "IVA de la factura de una donación (si se solicita). Confirmar con el gestor del club"],
  ["ULTIMO_NUMERO_FACTURA", "0", "Lo actualiza el script. No tocar salvo para corregir"],
  ["ULTIMA_REFERENCIA", "0", "Lo actualiza el script. No tocar"],
  ["CARPETA_RAIZ_ID", "", "Lo rellena 'Configurar (primera vez)'"]
];

// Ofertas iniciales: las 3 del programa de colaboradores (PDF).
// Los importes son ORIENTATIVOS: se cambian en la pestaña "Ofertas".
const OFERTAS_POR_DEFECTO = [
  ["donacion", "SI", "Donar", "Donación", "Donación voluntaria", "donacion", 5,
   "Realiza una donación voluntaria para aportar al bienestar del club.",
   "Recibo de la donación por correo; Factura solo si la solicitas",
   0],
  ["bronce", "SI", "Colaborar", "Bronce", "Colaborador base", "especie", 0,
   "Producto o servicio útil para el día a día del club.",
   "Logo en redes sociales (incluido); 3 menciones en redes por temporada; Presencia general en carteles de partido; Asociación de marca: Colaborador",
   1],
  ["plata", "SI", "Patrocinar", "Plata", "Patrocinador activo", "mixto", 300,
   "Aportación económica, que puede combinarse con producto o servicio, con visibilidad media.",
   "Logo en redes sociales (destacado); 5 menciones en redes por temporada; Presencia visible en carteles de partido; Asociación de marca: Patrocinador",
   2],
  ["oro", "SI", "Patrocinar", "Oro", "Patrocinador destacado", "mixto", 1000,
   "Patrocinio con presencia destacada en canales y eventos del club.",
   "Logo en redes sociales (preferente); 10 menciones en redes por temporada; Presencia destacada en carteles de partido; MVP de la jornada patrocinado (partidos locales); Asociación de marca: Patrocinador principal",
   3]
];


/* ============================================================
   MENÚ E INSTALACIÓN
   ============================================================ */

function onOpen(){
  SpreadsheetApp.getUi()
    .createMenu("Patrocinios")
    .addItem("Configurar (primera vez)", "configurar")
    .addSeparator()
    .addItem("Emitir recibo / factura de la fila seleccionada", "emitirFacturaFilaSeleccionada")
    .addItem("Reenviar contrato de la fila seleccionada", "reenviarContratoFilaSeleccionada")
    .addSeparator()
    .addItem("Revisar pagos y plazos ahora", "revisarPagosYPlazos")
    .addToUi();
}

/**
 * Crea las pestañas, la carpeta raíz en Drive y el disparador que
 * emite la factura al marcar "Pagado". Se puede ejecutar varias
 * veces: no borra nada que ya exista.
 */
function configurar(){
  const ss = SpreadsheetApp.getActiveSpreadsheet();

  // Config
  let hConfig = ss.getSheetByName(HOJA_CONFIG);
  if(!hConfig){
    hConfig = ss.insertSheet(HOJA_CONFIG);
    hConfig.getRange(1, 1, 1, 3).setValues([["Clave", "Valor", "Explicación"]]).setFontWeight("bold");
  }
  const existentes = new Set(hConfig.getRange(1, 1, hConfig.getLastRow(), 1).getValues().map(r => r[0]));
  CONFIG_POR_DEFECTO.forEach(fila => {
    if(!existentes.has(fila[0])) hConfig.appendRow(fila);
  });
  hConfig.setFrozenRows(1);
  hConfig.autoResizeColumns(1, 3);

  // Ofertas
  let hOfertas = ss.getSheetByName(HOJA_OFERTAS);
  if(!hOfertas){
    hOfertas = ss.insertSheet(HOJA_OFERTAS);
    hOfertas.getRange(1, 1, 1, COLUMNAS_OFERTAS.length).setValues([COLUMNAS_OFERTAS]).setFontWeight("bold");
    hOfertas.getRange(2, 1, OFERTAS_POR_DEFECTO.length, COLUMNAS_OFERTAS.length).setValues(OFERTAS_POR_DEFECTO);
    hOfertas.setFrozenRows(1);
    hOfertas.getRange("B2:B").setDataValidation(
      SpreadsheetApp.newDataValidation().requireValueInList(["SI", "NO"], true).build());
    hOfertas.getRange("F2:F").setDataValidation(
      SpreadsheetApp.newDataValidation().requireValueInList(["donacion", "especie", "dinero", "mixto"], true).build());
  }

  // Solicitudes
  let hSol = ss.getSheetByName(HOJA_SOLICITUDES);
  if(!hSol){
    hSol = ss.insertSheet(HOJA_SOLICITUDES, 0);
    hSol.getRange(1, 1, 1, COLUMNAS_SOLICITUDES.length).setValues([COLUMNAS_SOLICITUDES])
      .setFontWeight("bold").setBackground("#2e1150").setFontColor("#ffffff");
    hSol.setFrozenRows(1);
    hSol.setFrozenColumns(1);
    const colEstado = COLUMNAS_SOLICITUDES.indexOf("Estado") + 1;
    hSol.getRange(2, colEstado, hSol.getMaxRows() - 1, 1).setDataValidation(
      SpreadsheetApp.newDataValidation().requireValueInList(ESTADOS, true).build());
  }else{
    const cab = hSol.getRange(1, 1, 1, hSol.getLastColumn()).getValues()[0];
    COLUMNAS_SOLICITUDES.filter(c => cab.indexOf(c) < 0).forEach(c => {
      hSol.getRange(1, hSol.getLastColumn() + 1).setValue(c)
        .setFontWeight("bold").setBackground("#2e1150").setFontColor("#ffffff");
    });
    const colEstado = cab.indexOf("Estado") + 1;
    if(colEstado > 0){
      hSol.getRange(2, colEstado, hSol.getMaxRows() - 1, 1).setDataValidation(
        SpreadsheetApp.newDataValidation().requireValueInList(ESTADOS, true).build());
    }
  }

  // Carpeta raíz en Drive
  const config = leerConfig_();
  if(!config.CARPETA_RAIZ_ID){
    const carpeta = DriveApp.createFolder("Patrocinios UE Castellbisbal");
    guardarConfig_("CARPETA_RAIZ_ID", carpeta.getId());
  }

  // Disparador: al editar el Sheet (para "Pagado" -> factura)
  const yaExiste = ScriptApp.getProjectTriggers()
    .some(t => t.getHandlerFunction() === "alEditar");
  if(!yaExiste){
    ScriptApp.newTrigger("alEditar").forSpreadsheet(ss).onEdit().create();
  }
  // Disparador: cada 15 minutos, pagos del banco y plazos de pago
  const yaHayRevision = ScriptApp.getProjectTriggers()
    .some(t => t.getHandlerFunction() === "revisarPagosYPlazos");
  if(!yaHayRevision){
    ScriptApp.newTrigger("revisarPagosYPlazos").timeBased().everyMinutes(15).create();
  }

  SpreadsheetApp.getUi().alert(
    "Configuración lista.\n\n" +
    "1. Rellena en la pestaña Config: CLUB_DIRECCION, CLUB_EMAIL y BIZUM_TELEFONO.\n" +
    "2. Revisa importes y contraprestaciones en la pestaña Ofertas.\n" +
    "3. Implementa el script como aplicación web (ver README) y copia la URL en patrocinio.html."
  );
}


/* ============================================================
   API PARA LA WEB
   ============================================================ */

function doGet(e){
  const accion = (e && e.parameter && e.parameter.accion) || "ofertas";
  if(accion === "ofertas"){
    const config = leerConfig_();
    return json_({
      ok: true,
      temporada: config.TEMPORADA,
      ivaPorcentaje: Number(config.IVA_PORCENTAJE) || 0,
      ofertas: leerOfertas_(true)
    });
  }
  return json_({ ok: false, error: "Acción desconocida" });
}

function doPost(e){
  let datos;
  try{
    datos = JSON.parse(e.postData.contents);
  }catch(err){
    return json_({ ok: false, error: "Datos no válidos" });
  }

  // Campo trampa anti-spam: las personas no lo ven ni lo rellenan
  if(datos.web){
    return json_({ ok: true, referencia: "OK" });
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try{
    const resultado = registrarSolicitud_(datos);
    return json_(resultado);
  }catch(err){
    console.error(err);
    return json_({ ok: false, error: err.message || String(err) });
  }finally{
    lock.releaseLock();
  }
}


/* ============================================================
   SOLICITUD -> FILA + CARPETA + CONTRATO + CORREO
   ============================================================ */

function registrarSolicitud_(d){
  const config = leerConfig_();
  const oferta = leerOfertas_(true).find(o => o.id === String(d.ofertaId || ""));
  if(!oferta) throw new Error("La oferta elegida ya no está disponible.");

  const limpio = validarSolicitud_(d, oferta);
  const esDonacion = oferta.tipo === "donacion";

  const ivaPct = esDonacion ? 0 : (Number(config.IVA_PORCENTAJE) || 0);
  const iva = redondear_(limpio.importe * ivaPct / 100);
  const total = redondear_(limpio.importe + iva);

  const num = (Number(config.ULTIMA_REFERENCIA) || 0) + 1;
  guardarConfig_("ULTIMA_REFERENCIA", String(num));
  const temporadaCorta = String(config.TEMPORADA).replace(/\D/g, "").slice(-4);   // "2728"
  const referencia = "UECB-" + temporadaCorta + "-" + String(num).padStart(3, "0");

  const ahora = new Date();
  const aceptacion = (esDonacion ? "Donación confirmada en la web por " : "Aceptado en la web por ") +
    limpio.representante + " el " + formatoFechaHora_(ahora);

  // Carpeta de la empresa
  const carpeta = carpetaEmpresa_(config, referencia, limpio.empresa);

  const sol = Object.assign({}, limpio, {
    referencia, oferta, iva, total, ivaPct, aceptacion,
    fecha: ahora, temporada: config.TEMPORADA
  });

  const estado = total > 0 ? "Pendiente de pago" : "Contrato enviado";
  const plazoHoras = Number(config.PLAZO_PAGO_HORAS) || 168;
  const limite = total > 0 ? new Date(ahora.getTime() + plazoHoras * 3600 * 1000) : "";
  sol.limite = limite;
  sol.plazoHoras = plazoHoras;

  // Contrato (las donaciones no tienen)
  let pdfContrato = null, archivoContrato = null;
  if(!esDonacion){
    pdfContrato = Utilities.newBlob(htmlContrato_(sol, config), MimeType.HTML,
        "Contrato " + referencia + ".html")
      .getAs(MimeType.PDF)
      .setName("Contrato " + referencia + " - " + limpio.empresa + ".pdf");
    archivoContrato = carpeta.createFile(pdfContrato);
  }

  // Fila en el Sheet
  const fila = {
    "Referencia": referencia,
    "Fecha solicitud": ahora,
    "Temporada": config.TEMPORADA,
    "Oferta": oferta.nombre,
    "Nivel": oferta.nivel,
    "Vía": oferta.via,
    "Tipo de aportación": limpio.tipoAportacion,
    "Empresa / razón social": limpio.empresa,
    "CIF / NIF": limpio.cif,
    "Dirección fiscal": limpio.direccion,
    "Código postal": limpio.cp,
    "Población": limpio.poblacion,
    "Representante": limpio.representante,
    "DNI representante": limpio.dniRepresentante,
    "Cargo": limpio.cargo,
    "Correo": limpio.correo,
    "Teléfono": limpio.telefono,
    "Importe económico (€)": limpio.importe,
    "IVA (€)": iva,
    "Total a pagar (€)": total,
    "Aportación en especie": limpio.especie,
    "Valor estimado especie (€)": limpio.valorEspecie,
    "Comentarios": limpio.comentarios,
    "Aceptación contrato": aceptacion,
    "Estado": estado,
    "Carpeta": carpeta.getUrl(),
    "Contrato PDF": archivoContrato ? archivoContrato.getUrl() : "",
    "Factura solicitada": limpio.facturaSolicitada ? "SI" : "NO",
    "Límite de pago": limite
  };
  const hoja = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(HOJA_SOLICITUDES);
  hoja.appendRow(COLUMNAS_SOLICITUDES.map(c => fila[c] !== undefined ? fila[c] : ""));

  // Correo a la empresa (con copia al club). Si falla (p. ej. cuota de
  // correos agotada) la solicitud ya está guardada: se anota y se puede
  // reenviar luego desde el menú.
  try{
    if(esDonacion) enviarCorreoDonacion_(sol, config);
    else enviarCorreoContrato_(sol, config, pdfContrato);
  }catch(err){
    escribirCelda_(hoja, hoja.getLastRow(), "Notas internas",
      "No se pudo enviar el correo: " + err.message);
  }

  return {
    ok: true,
    referencia,
    donacion: esDonacion,
    facturaSolicitada: limpio.facturaSolicitada,
    empresa: limpio.empresa,
    correo: limpio.correo,
    importe: limpio.importe,
    iva, total, ivaPorcentaje: ivaPct,
    pago: total > 0 ? {
      bizum: config.BIZUM_TELEFONO || "",
      iban: config.IBAN || "",
      concepto: referencia,
      plazoHoras: Number(config.PLAZO_PAGO_HORAS) || 168,
      limite: limite ? limite.toISOString() : ""
    } : null
  };
}

function validarSolicitud_(d, oferta){
  const txt = (v, max) => String(v == null ? "" : v).trim().slice(0, max || 300);
  const num = v => {
    const n = Number(String(v == null ? "" : v).replace(",", "."));
    return isFinite(n) && n > 0 ? redondear_(n) : 0;
  };

  const r = {
    empresa: txt(d.empresa, 150),
    cif: txt(d.cif, 15).toUpperCase().replace(/[\s-]/g, ""),
    direccion: txt(d.direccion, 200),
    cp: txt(d.cp, 10),
    poblacion: txt(d.poblacion, 100),
    representante: txt(d.representante, 120),
    dniRepresentante: txt(d.dniRepresentante, 15).toUpperCase().replace(/[\s-]/g, ""),
    cargo: txt(d.cargo, 80),
    correo: txt(d.correo, 150).toLowerCase(),
    telefono: txt(d.telefono, 30),
    importe: num(d.importe),
    especie: txt(d.especie, 1000),
    valorEspecie: num(d.valorEspecie),
    comentarios: txt(d.comentarios, 1000),
    facturaSolicitada: d.facturaSolicitada === true
  };

  const tipo = String(oferta.tipo).toLowerCase();
  if(tipo === "donacion") return validarDonacion_(r, oferta);
  r.facturaSolicitada = true;   // los patrocinios con dinero siempre se facturan

  const faltan = [];
  if(!r.empresa) faltan.push("empresa");
  if(!r.direccion) faltan.push("dirección");
  if(!r.cp) faltan.push("código postal");
  if(!r.poblacion) faltan.push("población");
  if(!r.representante) faltan.push("representante");
  if(faltan.length) throw new Error("Faltan datos: " + faltan.join(", ") + ".");

  if(!/^[A-Z0-9]{8,10}$/.test(r.cif)) throw new Error("El CIF / NIF no parece válido.");
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(r.correo)) throw new Error("El correo no parece válido.");
  if(d.aceptaContrato !== true) throw new Error("Hay que aceptar las condiciones del acuerdo.");

  if(tipo === "especie"){
    r.importe = 0;
    if(!r.especie) throw new Error("Describe el producto o servicio que aportas.");
  }else if(tipo === "dinero"){
    r.especie = "";
    r.valorEspecie = 0;
    if(r.importe < oferta.importeMinimo) throw new Error("El importe mínimo de esta oferta es " + euros_(oferta.importeMinimo) + ".");
  }else{ // mixto: dinero obligatorio (mínimo) + especie opcional
    if(r.importe < oferta.importeMinimo) throw new Error("La aportación económica mínima de esta oferta es " + euros_(oferta.importeMinimo) + ".");
  }

  r.tipoAportacion = r.importe > 0 && r.especie ? "Dinero y especie"
    : r.importe > 0 ? "Dinero" : "Especie";
  return r;
}

/** Donación: basta con nombre y correo; los datos fiscales solo si pide factura. */
function validarDonacion_(r, oferta){
  r.especie = "";
  r.valorEspecie = 0;
  r.dniRepresentante = "";
  r.cargo = "";
  if(!r.representante) throw new Error("Falta tu nombre.");
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(r.correo)) throw new Error("El correo no parece válido.");
  if(!(r.importe > 0)) throw new Error("Indica el importe de la donación.");
  if(r.importe < oferta.importeMinimo) throw new Error("La donación mínima es " + euros_(oferta.importeMinimo) + ".");
  if(r.facturaSolicitada){
    const faltan = [];
    if(!r.cif) faltan.push("NIF / CIF");
    if(!r.direccion) faltan.push("dirección");
    if(!r.cp) faltan.push("código postal");
    if(!r.poblacion) faltan.push("población");
    if(faltan.length) throw new Error("Para la factura faltan: " + faltan.join(", ") + ".");
  }
  if(r.cif && !/^[A-Z0-9]{8,10}$/.test(r.cif)) throw new Error("El NIF / CIF no parece válido.");
  if(!r.empresa) r.empresa = r.representante;
  r.tipoAportacion = "Donación";
  return r;
}


/* ============================================================
   FACTURAS
   ============================================================ */

/** Disparador instalable: si una fila pasa a "Pagado", se emite recibo / factura. */
function alEditar(e){
  const hoja = e.range.getSheet();
  if(hoja.getName() !== HOJA_SOLICITUDES) return;
  const colEstado = COLUMNAS_SOLICITUDES.indexOf("Estado") + 1;
  if(e.range.getColumn() > colEstado || e.range.getLastColumn() < colEstado) return;

  for(let fila = e.range.getRow(); fila <= e.range.getLastRow(); fila++){
    if(fila < 2) continue;
    const estado = hoja.getRange(fila, colEstado).getValue();
    if(estado === "Pagado"){
      try{
        procesarPago_(fila);
      }catch(err){
        escribirCelda_(hoja, fila, "Notas internas", "Error al emitir recibo / factura: " + err.message);
      }
    }
  }
}

function emitirFacturaFilaSeleccionada(){
  const hoja = SpreadsheetApp.getActiveSheet();
  const ui = SpreadsheetApp.getUi();
  if(hoja.getName() !== HOJA_SOLICITUDES){
    ui.alert("Selecciona una fila de la pestaña " + HOJA_SOLICITUDES + ".");
    return;
  }
  try{
    const emitidos = procesarPago_(hoja.getActiveRange().getRow());
    ui.alert(emitidos.join(" y ") + " emitido(s) y enviado(s).");
  }catch(err){
    ui.alert(err.message);
  }
}

/**
 * Pago recibido:
 * - patrocinio -> factura
 * - donación   -> recibo, y factura solo si "Factura solicitada" = SI
 * Devuelve la lista de documentos emitidos, p. ej. ["Recibo DON27-0001"].
 */
function procesarPago_(fila){
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try{
    const hoja = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(HOJA_SOLICITUDES);
    const s = leerFila_(hoja, fila);
    if(!s["Referencia"]) throw new Error("La fila " + fila + " no es una solicitud.");
    if(!(Number(s["Importe económico (€)"]) > 0)){
      throw new Error("Esta solicitud no tiene importe económico: no hay nada que facturar (aportación solo en especie).");
    }

    const config = leerConfig_();
    if(!config.CLUB_DIRECCION) throw new Error("Falta CLUB_DIRECCION en la pestaña Config: es obligatoria en recibos y facturas.");

    const esDonacion = s["Tipo de aportación"] === "Donación";
    const quiereFactura = !esDonacion || String(s["Factura solicitada"]).toUpperCase() === "SI";
    if(esDonacion && s["Nº recibo"] && (!quiereFactura || s["Nº factura"])){
      throw new Error("Esta donación ya tiene el recibo " + s["Nº recibo"] + (s["Nº factura"] ? " y la factura " + s["Nº factura"] : "") + ".");
    }
    if(!esDonacion && s["Nº factura"]) throw new Error("Esta solicitud ya tiene la factura " + s["Nº factura"] + ".");

    const hoy = new Date();
    const fechaPago = s["Fecha pago"] instanceof Date ? s["Fecha pago"] : hoy;
    const carpeta = carpetaDesdeUrl_(s["Carpeta"]) ||
      carpetaEmpresa_(config, s["Referencia"], s["Empresa / razón social"]);

    const adjuntos = [];
    const emitidos = [];

    if(esDonacion && !s["Nº recibo"]){
      const n = (Number(config.ULTIMO_NUMERO_RECIBO) || 0) + 1;
      const numero = config.SERIE_RECIBO + String(n).padStart(4, "0");
      const pdf = Utilities.newBlob(htmlRecibo_(s, config, numero, hoy, fechaPago), MimeType.HTML, "Recibo " + numero + ".html")
        .getAs(MimeType.PDF)
        .setName("Recibo donación " + numero + " - " + s["Empresa / razón social"] + ".pdf");
      const archivo = carpeta.createFile(pdf);
      guardarConfig_("ULTIMO_NUMERO_RECIBO", String(n));
      escribirCelda_(hoja, fila, "Nº recibo", numero);
      escribirCelda_(hoja, fila, "Recibo PDF", archivo.getUrl());
      adjuntos.push(pdf);
      emitidos.push("Recibo " + numero);
    }

    if(quiereFactura && !s["Nº factura"]){
      if(!s["CIF / NIF"] || !s["Dirección fiscal"]){
        throw new Error("Para la factura faltan el NIF / CIF o la dirección fiscal en la fila " + fila + ".");
      }
      const n = (Number(config.ULTIMO_NUMERO_FACTURA) || 0) + 1;
      const numero = config.SERIE_FACTURA + String(n).padStart(4, "0");
      const pdf = Utilities.newBlob(htmlFactura_(s, config, numero, hoy, fechaPago), MimeType.HTML, "Factura " + numero + ".html")
        .getAs(MimeType.PDF)
        .setName("Factura " + numero + " - " + s["Empresa / razón social"] + ".pdf");
      const archivo = carpeta.createFile(pdf);
      guardarConfig_("ULTIMO_NUMERO_FACTURA", String(n));
      escribirCelda_(hoja, fila, "Nº factura", numero);
      escribirCelda_(hoja, fila, "Factura PDF", archivo.getUrl());
      adjuntos.push(pdf);
      emitidos.push("Factura " + numero);
    }

    escribirCelda_(hoja, fila, "Fecha pago", fechaPago);
    escribirCelda_(hoja, fila, "Estado", quiereFactura ? "Facturado" : "Recibo enviado");

    const que = emitidos.map(t => "<b>" + esc_(t) + "</b>").join(" y ");
    const opciones = {
      name: config.CLUB_NOMBRE,
      attachments: adjuntos,
      htmlBody:
        "<p>Hola " + esc_(s["Representante"]) + ",</p>" +
        (esDonacion
          ? "<p>Hemos recibido tu donación de " + euros_(s["Total a pagar (€)"]) + " (" + esc_(s["Referencia"]) + "). " +
            "¡Muchísimas gracias por aportar al bienestar de la UE Castellbisbal!</p>"
          : "<p>Hemos recibido el pago de vuestro patrocinio (" + esc_(s["Referencia"]) + "). " +
            "¡Muchas gracias por apoyar a la UE Castellbisbal!</p>") +
        "<p>Te adjuntamos: " + que + ".</p>" +
        "<p>Un saludo,<br>" + esc_(config.CLUB_NOMBRE) + "</p>"
    };
    if(config.CLUB_EMAIL){ opciones.cc = config.CLUB_EMAIL; opciones.replyTo = config.CLUB_EMAIL; }
    MailApp.sendEmail(s["Correo"], emitidos.join(" y ") + " — UE Castellbisbal", "", opciones);

    return emitidos;
  }finally{
    lock.releaseLock();
  }
}

function reenviarContratoFilaSeleccionada(){
  const hoja = SpreadsheetApp.getActiveSheet();
  const ui = SpreadsheetApp.getUi();
  if(hoja.getName() !== HOJA_SOLICITUDES){
    ui.alert("Selecciona una fila de la pestaña " + HOJA_SOLICITUDES + ".");
    return;
  }
  const s = leerFila_(hoja, hoja.getActiveRange().getRow());
  const id = idDesdeUrl_(s["Contrato PDF"]);
  if(!id){ ui.alert("Esta fila no tiene contrato."); return; }
  const config = leerConfig_();
  const opciones = {
    name: config.CLUB_NOMBRE,
    attachments: [DriveApp.getFileById(id).getBlob()],
    htmlBody: "<p>Hola " + esc_(s["Representante"]) + ",</p><p>Os reenviamos el acuerdo de " +
      "colaboración " + esc_(s["Referencia"]) + ".</p><p>Un saludo,<br>" + esc_(config.CLUB_NOMBRE) + "</p>"
  };
  if(config.CLUB_EMAIL){ opciones.cc = config.CLUB_EMAIL; opciones.replyTo = config.CLUB_EMAIL; }
  MailApp.sendEmail(s["Correo"], "Acuerdo de colaboración " + s["Referencia"] + " — UE Castellbisbal", "", opciones);
  ui.alert("Contrato reenviado a " + s["Correo"] + ".");
}


/* ============================================================
   REVISIÓN AUTOMÁTICA: PAGOS DEL BANCO Y PLAZOS DE PAGO
   ============================================================ */

/** Disparador cada 15 minutos (y menú "Revisar pagos y plazos ahora"). */
function revisarPagosYPlazos(){
  // Primero los pagos: así no caduca nada que ya esté pagado
  try{ revisarCorreosBanco_(); }catch(err){ console.error("Correos del banco: " + err); }
  revisarPlazos_();
}

/**
 * Busca en Gmail los avisos del banco (remitente BANCO_REMITENTE) de las
 * últimas 72 h que no se han procesado, y si contienen una referencia
 * UECB-xxxx-xxx pendiente Y el importe exacto, marca la solicitud como
 * pagada. Si el importe no coincide, solo deja una nota para revisarla.
 * Requiere que esos avisos lleguen a la cuenta de Google del script
 * (directamente o reenviados con un filtro de Gmail).
 */
function revisarCorreosBanco_(){
  const config = leerConfig_();
  const remitente = String(config.BANCO_REMITENTE || "").trim();
  if(!remitente) return;   // sin remitente configurado no se lee nada: evita confundir los correos del propio club

  const etiquetaNombre = "Patrocinios-procesado";
  const etiqueta = GmailApp.getUserLabelByName(etiquetaNombre) || GmailApp.createLabel(etiquetaNombre);
  const consulta = "from:(" + remitente + ") newer_than:3d -label:" + etiquetaNombre +
    (config.BANCO_BUSQUEDA_EXTRA ? " " + config.BANCO_BUSQUEDA_EXTRA : "");
  const hilos = GmailApp.search(consulta, 0, 50);
  if(!hilos.length) return;

  const hoja = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(HOJA_SOLICITUDES);
  const yo = String(Session.getEffectiveUser().getEmail() || "").toLowerCase();

  hilos.forEach(hilo => {
    hilo.getMessages().forEach(m => {
      if(yo && String(m.getFrom()).toLowerCase().indexOf(yo) >= 0) return;   // nunca nuestros propios correos
      const texto = m.getSubject() + "\n" + m.getPlainBody();
      const refs = (texto.toUpperCase().match(/UECB-\d{4}-\d{3}/g) || []);
      const importes = importesEnTexto_(texto);
      [...new Set(refs)].forEach(ref => {
        const fila = buscarFilaPorReferencia_(hoja, ref);
        if(!fila) return;
        const s = leerFila_(hoja, fila);
        if(s["Estado"] !== "Pendiente de pago" && s["Estado"] !== "Caducado") return;
        const total = Number(s["Total a pagar (€)"]) || 0;
        if(importes.some(n => Math.abs(n - total) < 0.005)){
          escribirCelda_(hoja, fila, "Fecha pago", m.getDate());
          escribirCelda_(hoja, fila, "Estado", "Pagado");
          anotar_(hoja, fila, "Pago detectado automáticamente en el correo del banco (" + formatoFechaHora_(m.getDate()) + ")" +
            (s["Estado"] === "Caducado" ? ", después del plazo" : "") + ".");
          try{ procesarPago_(fila); }
          catch(err){ anotar_(hoja, fila, "Error al emitir recibo / factura: " + err.message); }
        }else{
          anotar_(hoja, fila, "Aviso del banco con esta referencia pero el importe no coincide con " + euros_(total) +
            ": revisar a mano (" + formatoFechaHora_(m.getDate()) + ").");
        }
      });
    });
    hilo.addLabel(etiqueta);
  });
}

/** Recordatorio y caducidad del plazo de pago. */
function revisarPlazos_(){
  const hoja = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(HOJA_SOLICITUDES);
  if(!hoja || hoja.getLastRow() < 2) return;
  const config = leerConfig_();
  const ahora = new Date();
  const plazoHoras = Number(config.PLAZO_PAGO_HORAS) || 168;
  const diasRecordatorio = String(config.RECORDATORIOS_DIAS || "")
    .split(",").map(t => Number(String(t).replace(",", ".").trim())).filter(n => n > 0).sort((a, b) => a - b);

  for(let fila = 2; fila <= hoja.getLastRow(); fila++){
    const s = leerFila_(hoja, fila);
    if(s["Estado"] !== "Pendiente de pago") continue;
    const limite = s["Límite de pago"] instanceof Date ? s["Límite de pago"] : null;
    if(!limite) continue;

    if(ahora >= limite){
      escribirCelda_(hoja, fila, "Estado", "Caducado");
      anotar_(hoja, fila, "Caducado automáticamente el " + formatoFechaHora_(ahora) + " por no recibir el pago.");
      try{ enviarCorreoCaducado_(s, config); }catch(err){ anotar_(hoja, fila, "No se pudo avisar de la caducidad: " + err.message); }
      continue;
    }

    // Recordatorios en los días indicados desde el envío (por defecto 2, 4 y 6).
    // "Recordatorios enviados" cuenta cuántos se han mandado ya.
    const enviados = Number(s["Recordatorios enviados"]) || 0;
    if(enviados < diasRecordatorio.length){
      const envio = new Date(limite.getTime() - plazoHoras * 3600 * 1000);
      const toca = new Date(envio.getTime() + diasRecordatorio[enviados] * 24 * 3600 * 1000);
      if(ahora >= toca){
        try{
          enviarCorreoRecordatorio_(s, config, limite);
          escribirCelda_(hoja, fila, "Recordatorios enviados", enviados + 1);
          anotar_(hoja, fila, "Recordatorio " + (enviados + 1) + " enviado el " + formatoFechaHora_(ahora) + ".");
        }catch(err){ anotar_(hoja, fila, "No se pudo enviar el recordatorio: " + err.message); }
      }
    }
  }
}

function enviarCorreoRecordatorio_(s, c, limite){
  const opciones = {
    name: c.CLUB_NOMBRE,
    htmlBody:
      "<p>Hola " + esc_(s["Representante"]) + ",</p>" +
      "<p>Te recordamos que todavía no hemos recibido el pago de " + esc_(s["Referencia"]) + ":</p><ul>" +
      "<li>Importe: <b>" + euros_(s["Total a pagar (€)"]) + "</b></li>" +
      (c.BIZUM_TELEFONO ? "<li>Bizum al <b>" + esc_(c.BIZUM_TELEFONO) + "</b></li>" : "") +
      "<li>Concepto: <b>" + esc_(s["Referencia"]) + "</b></li>" +
      "<li>Antes del <b>" + formatoFechaHora_(limite) + "</b>" +
        (limite - new Date() <= 26 * 3600 * 1000 ? " — <b>es el último día</b>" : "") + "</li></ul>" +
      "<p>Si no lo recibimos a tiempo, la solicitud se anulará automáticamente. Si ya lo has pagado, ignora este mensaje.</p>" +
      "<p>Un saludo,<br>" + esc_(c.CLUB_NOMBRE) + "</p>"
  };
  if(c.CLUB_EMAIL) opciones.replyTo = c.CLUB_EMAIL;
  MailApp.sendEmail(s["Correo"], "Recordatorio de pago " + s["Referencia"] + " — UE Castellbisbal", "", opciones);
}

function enviarCorreoCaducado_(s, c){
  const esDonacion = s["Tipo de aportación"] === "Donación";
  const opciones = {
    name: c.CLUB_NOMBRE,
    htmlBody:
      "<p>Hola " + esc_(s["Representante"]) + ",</p>" +
      "<p>No hemos recibido el pago de " + esc_(s["Referencia"]) + " dentro del plazo, así que " +
      (esDonacion ? "la donación se ha anulado." : "el acuerdo de colaboración ha quedado sin efecto.") + "</p>" +
      "<p>Si lo has pagado y es un error, o si quieres volver a intentarlo, responde a este correo y lo revisamos.</p>" +
      "<p>Un saludo,<br>" + esc_(c.CLUB_NOMBRE) + "</p>"
  };
  if(c.CLUB_EMAIL){ opciones.cc = c.CLUB_EMAIL; opciones.replyTo = c.CLUB_EMAIL; }
  MailApp.sendEmail(s["Correo"], "Solicitud " + s["Referencia"] + " anulada por falta de pago — UE Castellbisbal", "", opciones);
}

/**
 * Importes que aparecen en un texto, solo si van junto a "€"/"EUR"/"euros"
 * o detrás de "importe"/"cantidad" (para no confundirlos con fechas, horas
 * o el número de la referencia): "25,00 €", "1.000,00 EUR", "€ 25.00",
 * "Importe: 25,00"...
 */
function importesEnTexto_(texto){
  const limpio = String(texto).replace(/UECB-\d{4}-\d{3}/gi, " ");
  const num = "(\\d{1,3}(?:[.\\s]\\d{3})+|\\d+)(?:[.,](\\d{1,2}))?";
  const patrones = [
    new RegExp(num + "\\s*(?:€|eur\\b|euros?\\b)", "gi"),
    new RegExp("(?:€|eur\\b)\\s*" + num, "gi"),
    new RegExp("(?:importe|cantidad)\\s*:?\\s*" + num, "gi")
  ];
  const out = [];
  patrones.forEach(re => {
    let m;
    while((m = re.exec(limpio)) !== null){
      const entero = m[1].replace(/[.\s]/g, "");
      const dec = m[2] ? (m[2].length === 1 ? m[2] + "0" : m[2]) : "00";
      out.push(Number(entero + "." + dec));
    }
  });
  return out;
}

function buscarFilaPorReferencia_(hoja, ref){
  if(hoja.getLastRow() < 2) return 0;
  const refs = hoja.getRange(2, 1, hoja.getLastRow() - 1, 1).getValues();
  for(let i = 0; i < refs.length; i++){
    if(String(refs[i][0]).toUpperCase() === ref) return i + 2;
  }
  return 0;
}

function anotar_(hoja, fila, texto){
  const cab = hoja.getRange(1, 1, 1, hoja.getLastColumn()).getValues()[0];
  const col = cab.indexOf("Notas internas") + 1;
  if(!col) return;
  const celda = hoja.getRange(fila, col);
  const previo = String(celda.getValue() || "");
  celda.setValue(previo ? previo + "\n" + texto : texto);
}

/* ============================================================
   DOCUMENTOS (HTML -> PDF)
   ============================================================ */

const ESTILO_DOC_ =
  "<style>" +
  "body{font-family:Arial,Helvetica,sans-serif;font-size:11pt;color:#111;margin:0;}" +
  "h1{font-size:20pt;color:#2e1150;margin:0 0 4px;letter-spacing:1px;}" +
  "h2{font-size:12pt;color:#7b35c8;border-bottom:2px solid #7b35c8;padding-bottom:4px;margin:22px 0 10px;text-transform:uppercase;}" +
  ".sub{color:#555;font-size:10pt;margin:0 0 18px;}" +
  "table{width:100%;border-collapse:collapse;}" +
  "td,th{padding:6px 8px;vertical-align:top;font-size:10.5pt;}" +
  ".partes td{width:50%;border:1px solid #ddd;}" +
  ".lineas th{background:#2e1150;color:#fff;text-align:left;}" +
  ".lineas td{border-bottom:1px solid #ddd;}" +
  ".num{text-align:right;white-space:nowrap;}" +
  ".total td{font-weight:bold;font-size:12pt;border-top:2px solid #2e1150;}" +
  "ul{margin:6px 0 0 18px;padding:0;} li{margin-bottom:3px;}" +
  ".nota{font-size:9pt;color:#555;margin-top:18px;}" +
  ".firmas td{width:50%;padding-top:40px;text-align:center;font-size:10pt;}" +
  "</style>";

function htmlContrato_(s, c){
  const o = s.oferta;
  const contra = String(o.contraprestaciones || "").split(";").map(t => t.trim()).filter(Boolean);
  const aporta = [];
  if(s.importe > 0){
    aporta.push("Aportación económica de " + euros_(s.importe) +
      (s.ivaPct ? " + IVA (" + s.ivaPct + "%: " + euros_(s.iva) + "), total " + euros_(s.total) : "") +
      ", a pagar por Bizum" + (c.IBAN ? " o transferencia" : "") + " antes del " +
      formatoFechaHora_(s.limite) + " (" + textoPlazo_(s.plazoHoras) + " desde la aceptación), indicando la referencia " +
      s.referencia + " como concepto.");
  }
  if(s.especie){
    aporta.push("Aportación en especie: " + s.especie +
      (s.valorEspecie ? " (valor estimado: " + euros_(s.valorEspecie) + ")" : "") + ".");
  }

  return "<html><head><meta charset='utf-8'>" + ESTILO_DOC_ + "</head><body>" +
    "<h1>ACUERDO DE COLABORACIÓN</h1>" +
    "<p class='sub'>UE Castellbisbal · Temporada " + esc_(s.temporada) + " · Referencia " + esc_(s.referencia) + "</p>" +
    "<p>El presente acuerdo establece la colaboración entre las siguientes partes para la temporada " + esc_(s.temporada) + ".</p>" +

    "<h2>Las partes</h2>" +
    "<table class='partes'><tr>" +
    "<td><b>EL CLUB</b><br>Entidad: " + esc_(c.CLUB_NOMBRE) + "<br>CIF: " + esc_(c.CLUB_CIF) +
      (c.CLUB_DIRECCION ? "<br>Domicilio: " + esc_(c.CLUB_DIRECCION) : "") +
      "<br>Representada por: " + esc_(c.CLUB_REPRESENTANTE) + (c.CLUB_CARGO ? " (" + esc_(c.CLUB_CARGO) + ")" : "") + "</td>" +
    "<td><b>LA EMPRESA</b><br>Empresa: " + esc_(s.empresa) + "<br>CIF / NIF: " + esc_(s.cif) +
      "<br>Domicilio: " + esc_(s.direccion) + ", " + esc_(s.cp) + " " + esc_(s.poblacion) +
      "<br>Representada por: " + esc_(s.representante) +
      (s.dniRepresentante ? " (DNI " + esc_(s.dniRepresentante) + ")" : "") +
      (s.cargo ? ", " + esc_(s.cargo) : "") + "</td>" +
    "</tr></table>" +

    "<h2>Nivel de colaboración acordado</h2>" +
    "<p><b>" + esc_(o.via) + " · " + esc_(o.nivel).toUpperCase() + "</b> — " + esc_(o.nombre) + "<br>" + esc_(o.descripcion) + "</p>" +

    "<h2>Prestaciones de cada parte</h2>" +
    "<table class='partes'><tr>" +
    "<td><b>LA EMPRESA APORTA</b><ul>" + aporta.map(t => "<li>" + esc_(t) + "</li>").join("") + "</ul></td>" +
    "<td><b>EL CLUB OFRECE</b><ul>" + contra.map(t => "<li>" + esc_(t) + "</li>").join("") + "</ul></td>" +
    "</tr></table>" +
    "<p class='nota'>La visibilidad concreta se adaptará al tipo de colaboración y a las posibilidades reales del club.</p>" +

    "<h2>Condiciones</h2>" +
    "<ul>" +
    "<li>Vigencia: temporada " + esc_(s.temporada) + ". El acuerdo podrá renovarse de mutuo acuerdo entre ambas partes.</li>" +
    (s.importe > 0 ? "<li>Si la aportación económica no se recibe dentro del plazo indicado, este acuerdo quedará " +
      "sin efecto automáticamente, sin obligación para ninguna de las partes.</li>" +
      "<li>El club emitirá la factura correspondiente a la aportación económica una vez recibido el pago.</li>" : "") +
    "<li>La empresa autoriza al club a usar su nombre y logotipo únicamente para las prestaciones descritas en este acuerdo.</li>" +
    "<li>Cualquiera de las partes podrá resolver el acuerdo por incumplimiento de la otra, comunicándolo por escrito.</li>" +
    "</ul>" +
    (s.comentarios ? "<p><b>Observaciones de la empresa:</b> " + esc_(s.comentarios) + "</p>" : "") +

    "<h2>Aceptación</h2>" +
    "<p>La empresa ha aceptado electrónicamente este acuerdo desde la web uecastellbisbal.cat. " +
      esc_(s.aceptacion) + " (correo: " + esc_(s.correo) + ").</p>" +
    "<table class='firmas'><tr>" +
    "<td>POR EL CLUB<br><br>" + esc_(c.CLUB_REPRESENTANTE) + "</td>" +
    "<td>POR LA EMPRESA<br><br>" + esc_(s.representante) + "<br><i>Aceptado electrónicamente</i></td>" +
    "</tr></table>" +
    "</body></html>";
}

function htmlFactura_(s, c, numero, fecha, fechaPago){
  let base = Number(s["Importe económico (€)"]) || 0;
  let iva = Number(s["IVA (€)"]) || 0;
  let ivaPct = base ? Math.round(iva / base * 100) : 0;
  if(s["Tipo de aportación"] === "Donación"){
    // Lo donado es el total pagado; si el gestor indica IVA, se desglosa dentro.
    ivaPct = Number(c.DONACION_IVA_PORCENTAJE) || 0;
    const pagado = base;
    base = redondear_(pagado / (1 + ivaPct / 100));
    iva = redondear_(pagado - base);
  }
  const total = redondear_(base + iva);

  return "<html><head><meta charset='utf-8'>" + ESTILO_DOC_ + "</head><body>" +
    "<h1>FACTURA</h1>" +
    "<p class='sub'>Nº " + esc_(numero) + " · Fecha de emisión: " + formatoFecha_(fecha) + "</p>" +
    "<table class='partes'><tr>" +
    "<td><b>EMISOR</b><br>" + esc_(c.CLUB_NOMBRE) + "<br>CIF: " + esc_(c.CLUB_CIF) + "<br>" + esc_(c.CLUB_DIRECCION) +
      (c.CLUB_EMAIL ? "<br>" + esc_(c.CLUB_EMAIL) : "") + "</td>" +
    "<td><b>CLIENTE</b><br>" + esc_(s["Empresa / razón social"]) + "<br>CIF / NIF: " + esc_(s["CIF / NIF"]) +
      "<br>" + esc_(s["Dirección fiscal"]) + "<br>" + esc_(s["Código postal"]) + " " + esc_(s["Población"]) + "</td>" +
    "</tr></table>" +

    "<h2>Detalle</h2>" +
    "<table class='lineas'>" +
    "<tr><th>Concepto</th><th class='num'>Importe</th></tr>" +
    "<tr><td>" + (s["Tipo de aportación"] === "Donación"
        ? "Donación voluntaria a la UE Castellbisbal, temporada " + esc_(s["Temporada"]) + ". Referencia " + esc_(s["Referencia"]) + "."
        : "Patrocinio " + esc_(s["Nivel"]) + " (" + esc_(s["Oferta"]) + ") — UE Castellbisbal, temporada " +
          esc_(s["Temporada"]) + ". Acuerdo " + esc_(s["Referencia"]) + ".") +
      "</td><td class='num'>" + euros_(base) + "</td></tr>" +
    "</table>" +
    "<table style='margin-top:10px'>" +
    "<tr><td class='num' style='width:80%'>Base imponible</td><td class='num'>" + euros_(base) + "</td></tr>" +
    "<tr><td class='num'>IVA (" + ivaPct + "%)</td><td class='num'>" + euros_(iva) + "</td></tr>" +
    "<tr class='total'><td class='num'>TOTAL</td><td class='num'>" + euros_(total) + "</td></tr>" +
    "</table>" +
    "<p class='nota'>Pagado el " + formatoFecha_(fechaPago) + " mediante Bizum / transferencia. Referencia de pago: " +
      esc_(s["Referencia"]) + ".</p>" +
    "</body></html>";
}

function htmlRecibo_(s, c, numero, fecha, fechaPago){
  const importe = Number(s["Total a pagar (€)"]) || Number(s["Importe económico (€)"]) || 0;
  const donante = s["Empresa / razón social"] || s["Representante"];
  return "<html><head><meta charset='utf-8'>" + ESTILO_DOC_ + "</head><body>" +
    "<h1>RECIBO DE DONACIÓN</h1>" +
    "<p class='sub'>Nº " + esc_(numero) + " · Fecha: " + formatoFecha_(fecha) + " · Referencia " + esc_(s["Referencia"]) + "</p>" +
    "<p>" + esc_(c.CLUB_NOMBRE) + ", con CIF " + esc_(c.CLUB_CIF) + " y domicilio en " + esc_(c.CLUB_DIRECCION) + ",</p>" +
    "<h2>Hace constar</h2>" +
    "<p>Que ha recibido de <b>" + esc_(donante) + "</b>" +
      (s["CIF / NIF"] ? " (NIF / CIF " + esc_(s["CIF / NIF"]) + ")" : "") +
      " la cantidad de <b>" + euros_(importe) + "</b> en concepto de <b>donación voluntaria</b> " +
      "para el bienestar del club, temporada " + esc_(s["Temporada"]) + ".</p>" +
    "<p>La donación se ha recibido el " + formatoFecha_(fechaPago) + " mediante Bizum / transferencia, " +
      "con carácter voluntario y sin contraprestación.</p>" +
    "<table class='firmas'><tr><td>POR EL CLUB<br><br>" + esc_(c.CLUB_REPRESENTANTE) +
      (c.CLUB_CARGO ? "<br>" + esc_(c.CLUB_CARGO) : "") + "</td><td></td></tr></table>" +
    "<p class='nota'>Este documento es un justificante de la donación recibida y no es una factura. " +
      "Si necesitas factura, solicítala al club.</p>" +
    "</body></html>";
}

function enviarCorreoDonacion_(s, c){
  const opciones = {
    name: c.CLUB_NOMBRE,
    htmlBody:
      "<p>Hola " + esc_(s.representante) + ",</p>" +
      "<p>¡Gracias por tu donación a la UE Castellbisbal! Para completarla, haz el pago:</p><ul>" +
      "<li>Importe: <b>" + euros_(s.total) + "</b></li>" +
      (c.BIZUM_TELEFONO ? "<li>Bizum al <b>" + esc_(c.BIZUM_TELEFONO) + "</b></li>" : "") +
      (c.IBAN ? "<li>O transferencia a <b>" + esc_(c.IBAN) + "</b></li>" : "") +
      "<li>Concepto: <b>" + esc_(s.referencia) + "</b></li>" +
      "<li>Antes del <b>" + formatoFechaHora_(s.limite) + "</b> (" + textoPlazo_(s.plazoHoras) + "). Pasado ese plazo, la donación se anula.</li></ul>" +
      "<p>Cuando lo recibamos te enviaremos el <b>recibo de la donación</b>" +
      (s.facturaSolicitada ? " y la <b>factura</b> que has solicitado" : "") + ".</p>" +
      "<p>Un saludo,<br>" + esc_(c.CLUB_NOMBRE) + "</p>"
  };
  if(c.CLUB_EMAIL){ opciones.cc = c.CLUB_EMAIL; opciones.replyTo = c.CLUB_EMAIL; }
  MailApp.sendEmail(s.correo, "Tu donación " + s.referencia + " — UE Castellbisbal", "", opciones);
}

function enviarCorreoContrato_(s, c, pdf){
  let pago = "";
  if(s.total > 0){
    pago = "<p><b>Pago:</b> " + euros_(s.total) +
      (s.iva ? " (" + euros_(s.importe) + " + IVA " + euros_(s.iva) + ")" : "") + "</p><ul>" +
      (c.BIZUM_TELEFONO ? "<li>Bizum al <b>" + esc_(c.BIZUM_TELEFONO) + "</b></li>" : "") +
      (c.IBAN ? "<li>O transferencia a <b>" + esc_(c.IBAN) + "</b></li>" : "") +
      "<li>Concepto: <b>" + esc_(s.referencia) + "</b></li>" +
      "<li>Plazo: antes del <b>" + formatoFechaHora_(s.limite) + "</b> (" + textoPlazo_(s.plazoHoras) + "). " +
        "Si no lo recibimos a tiempo, el acuerdo quedará sin efecto.</li></ul>" +
      "<p>En cuanto lo recibamos os enviaremos la factura por correo.</p>";
  }else{
    pago = "<p>Nos pondremos en contacto con vosotros para coordinar la entrega de vuestra aportación.</p>";
  }

  const opciones = {
    name: c.CLUB_NOMBRE,
    attachments: [pdf],
    htmlBody:
      "<p>Hola " + esc_(s.representante) + ",</p>" +
      "<p>¡Gracias por sumaros a la UE Castellbisbal como <b>" + esc_(s.oferta.nombre) + " (" + esc_(s.oferta.nivel) +
        ")</b> en la temporada " + esc_(s.temporada) + "!</p>" +
      "<p>Os adjuntamos el acuerdo de colaboración <b>" + esc_(s.referencia) + "</b> que habéis aceptado en la web.</p>" +
      pago +
      "<p>Un saludo,<br>" + esc_(c.CLUB_NOMBRE) + "</p>"
  };
  if(c.CLUB_EMAIL){ opciones.cc = c.CLUB_EMAIL; opciones.replyTo = c.CLUB_EMAIL; }
  MailApp.sendEmail(s.correo, "Acuerdo de colaboración " + s.referencia + " — UE Castellbisbal", "", opciones);
}


/* ============================================================
   UTILIDADES
   ============================================================ */

function leerOfertas_(soloActivas){
  const hoja = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(HOJA_OFERTAS);
  if(!hoja || hoja.getLastRow() < 2) return [];
  const valores = hoja.getRange(1, 1, hoja.getLastRow(), hoja.getLastColumn()).getValues();
  const cab = valores.shift().map(String);
  return valores
    .map(f => {
      const o = {};
      cab.forEach((k, i) => o[k] = f[i]);
      return {
        id: String(o.id || "").trim(),
        activa: String(o.activa).trim().toUpperCase() === "SI",
        via: String(o.via || ""),
        nivel: String(o.nivel || ""),
        nombre: String(o.nombre || ""),
        tipo: String(o.tipo || "especie").toLowerCase(),
        importeMinimo: Number(o.importe_minimo) || 0,
        descripcion: String(o.descripcion || ""),
        contraprestaciones: String(o.contraprestaciones || ""),
        orden: Number(o.orden) || 99
      };
    })
    .filter(o => o.id && (!soloActivas || o.activa))
    .sort((a, b) => a.orden - b.orden);
}

function leerConfig_(){
  const hoja = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(HOJA_CONFIG);
  const config = {};
  CONFIG_POR_DEFECTO.forEach(f => config[f[0]] = f[1]);
  if(hoja && hoja.getLastRow() > 1){
    hoja.getRange(2, 1, hoja.getLastRow() - 1, 2).getValues()
      .forEach(f => { if(f[0]) config[String(f[0]).trim()] = String(f[1]).trim(); });
  }
  return config;
}

function guardarConfig_(clave, valor){
  const hoja = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(HOJA_CONFIG);
  const claves = hoja.getRange(1, 1, hoja.getLastRow(), 1).getValues().map(f => f[0]);
  const i = claves.indexOf(clave);
  if(i >= 0) hoja.getRange(i + 1, 2).setValue(valor);
  else hoja.appendRow([clave, valor, ""]);
}

function carpetaEmpresa_(config, referencia, empresa){
  const raiz = DriveApp.getFolderById(config.CARPETA_RAIZ_ID);
  const nombreTemporada = String(config.TEMPORADA).replace("/", "-");
  const it = raiz.getFoldersByName(nombreTemporada);
  const temporada = it.hasNext() ? it.next() : raiz.createFolder(nombreTemporada);
  const nombre = referencia + " - " + String(empresa).replace(/[\/\\]/g, "-");
  const it2 = temporada.getFoldersByName(nombre);
  return it2.hasNext() ? it2.next() : temporada.createFolder(nombre);
}

function carpetaDesdeUrl_(url){
  const id = idDesdeUrl_(url);
  if(!id) return null;
  try{ return DriveApp.getFolderById(id); }catch(e){ return null; }
}

function idDesdeUrl_(url){
  const m = String(url || "").match(/[-\w]{25,}/);
  return m ? m[0] : "";
}

function leerFila_(hoja, fila){
  const cab = hoja.getRange(1, 1, 1, hoja.getLastColumn()).getValues()[0];
  const val = hoja.getRange(fila, 1, 1, hoja.getLastColumn()).getValues()[0];
  const o = {};
  cab.forEach((k, i) => o[k] = val[i]);
  return o;
}

function escribirCelda_(hoja, fila, columna, valor){
  const cab = hoja.getRange(1, 1, 1, hoja.getLastColumn()).getValues()[0];
  const i = cab.indexOf(columna);
  if(i >= 0) hoja.getRange(fila, i + 1).setValue(valor);
}

function json_(obj){
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function esc_(t){
  return String(t == null ? "" : t)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/** 168 -> "1 semana", 72 -> "3 días", 36 -> "36 horas" */
function textoPlazo_(horas){
  const h = Number(horas) || 0;
  if(h % 168 === 0) return h === 168 ? "1 semana" : (h / 168) + " semanas";
  if(h % 24 === 0) return h === 24 ? "24 horas" : (h / 24) + " días";
  return h + " horas";
}

function redondear_(n){ return Math.round(Number(n) * 100) / 100; }

function euros_(n){
  const partes = redondear_(n).toFixed(2).split(".");
  return partes[0].replace(/\B(?=(\d{3})+(?!\d))/g, ".") + "," + partes[1] + " €";
}

function formatoFecha_(d){
  return Utilities.formatDate(d, "Europe/Madrid", "dd/MM/yyyy");
}

function formatoFechaHora_(d){
  return Utilities.formatDate(d, "Europe/Madrid", "dd/MM/yyyy 'a las' HH:mm");
}
