# Patrocinios y colaboraciones 2027/28

Sistema para que empresas y autónomos elijan una oferta de patrocinio o colaboración, acepten el acuerdo desde la web, reciban el contrato en PDF, paguen por Bizum y reciban la factura. También admite **donaciones voluntarias** de cualquier persona o empresa.

- **Página web:** `patrocinio-2728-9138282b5b.html`. Es una página **oculta**: no está enlazada desde el menú ni desde ninguna otra página y lleva `noindex` para que no salga en Google. Solo entra quien tenga el enlace directo: `https://uecastellbisbal.cat/patrocinio-2728-9138282b5b.html`. Ojo: el repositorio es público, así que quien mire el código en GitHub puede encontrarla.
- **«Servidor»:** `Code.gs`, un Apps Script dentro de un Google Sheet del club, que guarda contratos y facturas en carpetas de Google Drive.

## Cómo funciona

1. La empresa elige una oferta (Bronce, Plata u Oro), rellena sus datos y acepta las condiciones.
2. El script:
   - apunta la solicitud en la pestaña **Solicitudes** con una referencia (`UECB-2728-001`…);
   - crea su carpeta en Drive: `Patrocinios UE Castellbisbal / 2027-28 / UECB-2728-001 - Empresa`;
   - genera el **contrato en PDF**, lo guarda en esa carpeta y lo envía por correo a la empresa, con copia al club.
3. La web le muestra a la empresa el importe con IVA, el **Bizum del club**, el concepto (la referencia) y la **fecha límite de pago**, con una cuenta atrás.
4. El pago se confirma de una de estas dos formas:
   - **Automática:** el script lee los avisos de Bizum del banco en Gmail. Si encuentra la referencia y el importe exacto, marca la fila como `Pagado` (ver «Detección automática de pagos»).
   - **Manual:** el tesorero cambia el **Estado** de la fila a `Pagado`.

   En los dos casos, el script:
   - emite la **factura en PDF** con numeración correlativa (`PAT27-0001`…);
   - la guarda en la carpeta de la empresa, la envía por correo y deja la fila en `Facturado`.

**Donaciones** (la primera opción de la página):
- Es una aportación voluntaria para el bienestar del club. No tiene contrato ni contraprestaciones y no lleva IVA.
- El donante solo da su nombre, su correo y el importe (mínimo orientativo: 5 €). Recibe por correo los datos de Bizum.
- Al marcar la fila como `Pagado`, se emite un **recibo de donación** (`DON27-0001`…) y se envía por correo. La fila queda en `Recibo enviado`.
- **Factura solo si se solicita:** si el donante marca «Necesito factura», tiene que dar su NIF / CIF y su dirección. Al marcar `Pagado` se emite el recibo **y** la factura, y la fila queda en `Facturado`. El IVA de esa factura sale de `Config → DONACION_IVA_PORCENTAJE` (por defecto 0; confirmadlo con el gestor).
- Si alguien pide la factura más tarde, cambia `Factura solicitada` a `SI`, completa sus datos fiscales y usa **Patrocinios → Emitir recibo / factura de la fila seleccionada**.

**Plazo de pago: 1 semana** (donaciones y patrocinios con dinero; no se aplica a las aportaciones en especie).
- La fila queda en `Pendiente de pago`, con su `Límite de pago`.
- Se envían **3 recordatorios** por correo, a los días 2, 4 y 6. El último avisa de que es el último día.
- Si a los 7 días no se ha recibido el pago, la fila pasa a `Caducado` y se avisa a la empresa y al club: el acuerdo queda sin efecto (o la donación, anulada).
- **Las filas nunca se borran.** Si un pago llega tarde, se acepta igual: el script lo detecta (o lo marca el tesorero a mano) y se factura.
- Todo esto lo hace un disparador que se ejecuta cada 15 minutos. También se puede lanzar desde **Patrocinios → Revisar pagos y plazos ahora**.
- Se cambia en `Config`: `PLAZO_PAGO_HORAS` (168 = 1 semana) y `RECORDATORIOS_DIAS` (`2,4,6`).

Las aportaciones solo en especie (Bronce) no se pagan ni se facturan: quedan en `Contrato enviado` y, cuando se entregan, se pueden marcar como `Especie entregada`.

## Instalación (una sola vez)

1. Con la cuenta de Google del club, crea un Google Sheet nuevo, por ejemplo «Patrocinios UE Castellbisbal».
2. Menú **Extensiones → Apps Script**. Borra lo que haya y pega el contenido de `Code.gs`. Guarda.
3. Vuelve al Sheet y recarga la página. Aparece el menú **Patrocinios**. Pulsa **Patrocinios → Configurar (primera vez)** y acepta los permisos que pide Google (Sheet, Drive y Gmail).
   Si ya lo habías configurado antes, vuelve a pulsarlo después de actualizar el código: añade las columnas y la configuración nuevas sin borrar nada.
   Esto crea las pestañas `Solicitudes`, `Ofertas` y `Config`, la carpeta en Drive y dos disparadores: el que factura al marcar `Pagado` y el de cada 15 minutos para pagos y plazos.
4. En la pestaña **Config** rellena:
   - `CLUB_DIRECCION`: la dirección fiscal del club. Es obligatoria para emitir facturas y recibos.
   - `CLUB_EMAIL`: el correo del club; recibe copia de todo.
   - `BIZUM_TELEFONO`: el número donde se paga por Bizum.
   - Si hace falta, revisa `CLUB_REPRESENTANTE`, `CLUB_CARGO`, `IVA_PORCENTAJE`, `IBAN`, `PLAZO_PAGO_HORAS` y `RECORDATORIOS_DIAS`.
   - `BANCO_REMITENTE`: para la detección automática de pagos (ver abajo).
5. En la pestaña **Ofertas** revisa los importes mínimos y las contraprestaciones. Los importes iniciales (300 € para Plata y 1.000 € para Oro) son **orientativos**.
6. En Apps Script: **Implementar → Nueva implementación → Aplicación web**.
   - Ejecutar como: **Yo** (la cuenta del club).
   - Quién tiene acceso: **Cualquier usuario**.
   - Copia la URL que termina en `/exec`.
7. En `patrocinio-2728-9138282b5b.html`, pega esa URL en `const URL_PATROCINIOS = "";`.
   Mientras esté vacía, la página funciona en **modo demostración**: no guarda nada ni envía correos.

Si cambias `Code.gs` más adelante: **Implementar → Gestionar implementaciones → Editar → Versión nueva**. Así se mantiene la misma URL.

## Detección automática de pagos (correos del banco)

1. Los avisos de Bizum del banco tienen que llegar al **Gmail de la cuenta donde está instalado el script**. Si llegan a otro correo, crea en ese correo una regla que los reenvíe a esta cuenta.
2. En `Config → BANCO_REMITENTE`, pon la dirección desde la que el banco envía esos avisos, por ejemplo `avisos@banco.es`.
   - Si el banco envía otros tipos de correo desde la misma dirección, puedes afinar con `BANCO_BUSQUEDA_EXTRA`, por ejemplo `subject:(Bizum recibido)`.
   - Mientras `BANCO_REMITENTE` esté vacío, no se lee ningún correo.
3. Cada 15 minutos, el script mira los avisos de los últimos 3 días que aún no ha procesado y busca el concepto (`UECB-2728-001`…) y el importe:
   - **Referencia e importe coinciden:** marca la fila como `Pagado`, guarda la fecha del aviso y emite el recibo o la factura.
   - **La referencia coincide pero el importe no:** no marca nada; deja una nota en `Notas internas` para revisarlo a mano.
   - Los correos procesados se etiquetan como `Patrocinios-procesado` en Gmail.
   - Nunca tiene en cuenta los correos enviados por la propia cuenta del club, como el contrato que lleva la referencia y el importe.
4. Si alguien pone mal el concepto del Bizum, el script no lo encontrará: el tesorero tendrá que marcar esa fila a mano.

## Uso diario

- **Ofertas:** se editan en la pestaña `Ofertas`. Pon `activa` en `NO` para retirar una. La columna `tipo` admite `especie`, `dinero` o `mixto`; en `mixto`, el dinero es obligatorio y la especie opcional.
- **Cobro:** si la detección automática no lo ha hecho, cuando llega el Bizum pon `Fecha pago` (opcional) y cambia `Estado` a `Pagado`. La factura (o el recibo, si es una donación) sale sola. Si algo falla, el motivo aparece en `Notas internas`.
- **Menú Patrocinios:**
  - *Emitir recibo / factura de la fila seleccionada*, por si no se emitió sola;
  - *Reenviar contrato de la fila seleccionada*;
  - *Revisar pagos y plazos ahora*.

## Pendiente de decidir con el club

- **IVA:** por defecto se aplica un 21 % a la aportación económica. Confirmadlo con el gestor del club, igual que el tratamiento de las aportaciones en especie. Se cambia en `Config → IVA_PORCENTAJE`.
- **Formato de los avisos del banco:** la detección está pensada para avisos con el importe en euros («25,00 €», «25,00 EUR», «Importe: 25,00») y el concepto del Bizum en el texto. Comprobadla con el primer pago real. Si el banco no incluye el concepto en el aviso, la detección no funcionará y habrá que confirmar a mano.
- **Pasarela con Bizum:** si algún día el club contrata un TPV virtual con Bizum (por ejemplo, Redsys a través de su banco), el pago se haría dentro de la web y ya no harían falta plazos ni avisos.
- **Cuota de correos:** una cuenta gratuita de Google puede enviar unos 100 correos al día desde Apps Script, que es de sobra para este uso.
