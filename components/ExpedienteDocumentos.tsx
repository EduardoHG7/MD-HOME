'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { FirmaPad } from '@/components/FirmaPad'
import { FirmarContrato } from '@/components/FirmarContrato'
import type { EventoDoc } from '@/components/DocumentosEvento'

// Expediente de documentos de un evento (Panatickets): checklist, contrato,
// slots de subida y formulario de comprobantes. Lo usan el admin
// (/admin/eventos/[id]/documentos, puede firmar) y los usuarios de la empresa
// (/usuario/documentos/[id], suben todo pero la firma queda al gerente).

interface Contrato {
  id: string
  archivoPath: string
  archivoNombre: string
  firmadoPath: string | null
  estado: string
  firmadoAt: string | null
  createdAt: string
  subidoPor: { name: string | null; email: string }
  firmadoPor: { name: string | null; email: string } | null
}

interface Formulario {
  razonSocial: string
  nombreComercial: string
  rucDv: string
  direccion: string
  provincia: string
  distrito: string
  corregimiento: string
  telefonos: string
  organizacion: string
  correoEnvio: string
  banco: string
  tipoCuenta: string
  numeroCuenta: string
  nombreCuenta: string
}

const FORM_VACIO: Formulario = {
  razonSocial: '', nombreComercial: '', rucDv: '', direccion: '', provincia: '',
  distrito: '', corregimiento: '', telefonos: '', organizacion: '', correoEnvio: '',
  banco: '', tipoCuenta: '', numeroCuenta: '', nombreCuenta: '',
}

interface EventoExp {
  nombre: string
  logisticaAplica: boolean | null
  cierreComentario: string | null
  cierreAprobado: boolean
  cierreAprobadoPor: string | null
  cierreAprobadoEn: string | null
}

const SLOTS_SUBIDA = [
  { tipo: 'AVISO_OPERACIONES', icono: '🏛️', titulo: 'Aviso de operaciones',            nota: 'PDF o imagen — la IA lo usa para llenar el formulario' },
  { tipo: 'CEDULA_REP_LEGAL',  icono: '🪪', titulo: 'Cédula del representante legal',  nota: 'PDF o imagen — la IA lo usa para llenar el formulario' },
  { tipo: 'LOGISTICA',         icono: '🚚', titulo: 'Logística',                       nota: 'Marca si aplica; si aplica, sube el documento' },
  { tipo: 'CIERRE',            icono: '🧾', titulo: 'Cierre',                          nota: 'Adjunta el cierre en imagen o PDF' },
  { tipo: 'GASTOS',            icono: '💸', titulo: 'Gastos',                          nota: 'Uber, aguas, transporte… puedes subir varios' },
  { tipo: 'PLANILLA',          icono: '👥', titulo: 'Planilla',                        nota: 'Se genera de los eventuales asignados; sube aquí la versión firmada' },
  // Opcional: no cuenta en el checklist ni para el aviso de expediente completo
  { tipo: 'OTRO',              icono: '📎', titulo: 'Otros documentos (opcional)',     nota: 'Cualquier documento adicional — puedes seleccionar varios a la vez' },
]

// Vercel corta cualquier request de más de 4.5 MB antes de llegar a la API
const MAX_SUBIDA_BYTES = 4.4 * 1024 * 1024

/**
 * Reduce fotos grandes (p. ej. tomadas con el celular) a JPEG de máx. 2000 px.
 * Si no se puede (formato raro, navegador viejo) devuelve el archivo original.
 */
async function comprimirImagen(file: File): Promise<File> {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size < 1.5 * 1024 * 1024) return file
  try {
    const bitmap = await createImageBitmap(file)
    const escala = Math.min(1, 2000 / Math.max(bitmap.width, bitmap.height))
    const canvas = document.createElement('canvas')
    canvas.width  = Math.round(bitmap.width * escala)
    canvas.height = Math.round(bitmap.height * escala)
    const ctx = canvas.getContext('2d')
    if (!ctx) return file
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    const blob = await new Promise<Blob | null>(r => canvas.toBlob(r, 'image/jpeg', 0.82))
    if (!blob || blob.size >= file.size) return file
    return new File([blob], file.name.replace(/\.\w+$/, '') + '.jpg', { type: 'image/jpeg' })
  } catch {
    return file
  }
}

/**
 * Sube un documento del expediente como body binario (no base64 en JSON, que
 * pesa 33% más) y devuelve un mensaje de error claro en vez de un genérico
 * "Error de conexión" cuando el servidor rechaza la subida.
 */
async function subirDocumento(eventoId: string, tipo: string, original: File): Promise<{ doc?: EventoDoc; error?: string }> {
  const file = await comprimirImagen(original)
  if (file.size > MAX_SUBIDA_BYTES) {
    return { error: `El archivo pesa ${(file.size / 1024 / 1024).toFixed(1)} MB; el máximo es ~4.4 MB. Comprímelo (por ejemplo con un compresor de PDF en línea) o súbelo como foto, e inténtalo de nuevo.` }
  }
  let res: Response
  try {
    res = await fetch(`/api/eventos/${eventoId}/documentos`, {
      method: 'POST',
      headers: {
        'Content-Type': file.type || 'application/octet-stream',
        'X-Doc-Tipo':   tipo,
        'X-File-Name':  encodeURIComponent(file.name),
      },
      body: file,
    })
  } catch {
    return { error: 'Error de conexión: no se pudo contactar al servidor. Revisa tu internet e inténtalo de nuevo.' }
  }
  let data: { error?: string } & Partial<EventoDoc> = {}
  try { data = await res.json() } catch {
    return { error: res.status === 413
      ? 'El archivo es demasiado grande para subirlo (máx. ~4.4 MB). Comprímelo e inténtalo de nuevo.'
      : `Error del servidor (${res.status}). Inténtalo de nuevo; si sigue fallando, avisa a soporte.` }
  }
  if (!res.ok) return { error: data.error ?? `Error al subir (${res.status})` }
  return { doc: data as EventoDoc }
}

const verUrl = (path: string) => `/api/fotos?path=${encodeURIComponent(path)}`

export function ExpedienteDocumentos({ eventoId, puedeFirmar, basePath, volverHref }: {
  eventoId: string
  puedeFirmar: boolean
  basePath: string      // prefijo de las vistas imprimibles: `${basePath}/formulario` y `${basePath}/planilla`
  volverHref: string
}) {
  const router = useRouter()

  const [evento,   setEvento]   = useState<EventoExp | null>(null)
  const [docs,     setDocs]     = useState<EventoDoc[]>([])
  const [contrato, setContrato] = useState<Contrato | null>(null)
  const [form,     setForm]     = useState<Formulario>(FORM_VACIO)
  const [loading,  setLoading]  = useState(true)

  const cargar = useCallback(async () => {
    const [ev, ds, ct, fm] = await Promise.all([
      fetch(`/api/eventos/${eventoId}`).then(r => r.json()),
      fetch(`/api/eventos/${eventoId}/documentos`).then(r => r.json()),
      fetch(`/api/eventos/${eventoId}/contrato`).then(r => r.json()),
      fetch(`/api/eventos/${eventoId}/formulario`).then(r => r.json()),
    ])
    if (ev && !ev.error) setEvento(ev)
    if (Array.isArray(ds)) setDocs(ds)
    setContrato(ct && !ct.error ? ct : null)
    if (fm && !fm.error) {
      setForm(prev => ({
        ...prev,
        ...Object.fromEntries(Object.entries(fm).filter(([k, v]) => k in FORM_VACIO && v != null)),
      }))
    }
    setLoading(false)
  }, [eventoId])

  useEffect(() => { cargar() }, [cargar])

  const tiene = (tipo: string) => docs.some(d => d.tipo === tipo)
  const logisticaOk = evento?.logisticaAplica === false ||
    (evento?.logisticaAplica === true && tiene('LOGISTICA'))
  const checklist = [
    { label: 'Aviso de operaciones', ok: tiene('AVISO_OPERACIONES') },
    { label: 'Cédula rep. legal',    ok: tiene('CEDULA_REP_LEGAL') },
    { label: 'Logística',            ok: logisticaOk },
    { label: 'Formulario',           ok: Boolean(form.razonSocial && form.rucDv) },
    { label: 'Cuenta bancaria',      ok: Boolean(form.banco && form.tipoCuenta && form.numeroCuenta && form.nombreCuenta) },
    { label: 'Cierre',               ok: tiene('CIERRE') },
    { label: 'Cierre aprobado',      ok: Boolean(evento?.cierreAprobado) },
    { label: 'Gastos',               ok: tiene('GASTOS') },
    { label: 'Planilla',             ok: tiene('PLANILLA') },
    { label: 'Contrato firmado',     ok: contrato?.estado === 'FIRMADO' },
  ]
  const completados = checklist.filter(c => c.ok).length

  if (loading) return <p className="text-gray-400 text-center py-10">Cargando documentos...</p>

  return (
    <div className="space-y-6 max-w-4xl">
      <div>
        <button onClick={() => router.push(volverHref)} className="text-sm text-gray-500 hover:text-gray-800">
          ← Volver
        </button>
        <h1 className="text-2xl font-bold text-gray-900 mt-2">📁 Documentos del evento</h1>
        <p className="text-gray-500 mt-1">{evento?.nombre ?? '...'}</p>
      </div>

      {/* Checklist */}
      <div className="card p-5">
        <div className="flex items-center justify-between mb-3">
          <p className="text-sm font-semibold text-gray-500 uppercase tracking-wide">Checklist</p>
          <span className={`text-xs font-bold px-3 py-1 rounded-full ${
            completados === checklist.length ? 'bg-green-100 text-green-700' : 'bg-amber-100 text-amber-700'
          }`}>
            {completados}/{checklist.length} completados
          </span>
        </div>
        <div className="flex flex-wrap gap-2">
          {checklist.map(c => (
            <span key={c.label} className={`text-xs px-3 py-1.5 rounded-full border font-medium ${
              c.ok ? 'bg-green-50 border-green-200 text-green-700' : 'bg-gray-50 border-gray-200 text-gray-400'
            }`}>
              {c.ok ? '✓' : '○'} {c.label}
            </span>
          ))}
        </div>
      </div>

      <SeccionContrato eventoId={eventoId} contrato={contrato} onChange={setContrato} puedeFirmar={puedeFirmar} />

      {/* Documentos por slot */}
      <div className="space-y-4">
        <h2 className="text-sm font-semibold text-gray-500 uppercase tracking-wide">Documentos</h2>
        {SLOTS_SUBIDA.map(slot => {
          const slotDocs = docs.filter(d => d.tipo === slot.tipo)
          const onSubido    = (doc: EventoDoc) => setDocs(prev => [doc, ...prev])
          const onEliminado = (docId: string)  => setDocs(prev => prev.filter(d => d.id !== docId))

          if (slot.tipo === 'LOGISTICA') {
            return (
              <SlotLogistica key={slot.tipo} eventoId={eventoId} slot={slot}
                aplica={evento?.logisticaAplica ?? null}
                docs={slotDocs} onSubido={onSubido} onEliminado={onEliminado}
                onAplica={aplica => setEvento(ev => ev ? { ...ev, logisticaAplica: aplica } : ev)} />
            )
          }
          if (slot.tipo === 'CIERRE') {
            return (
              <SlotCierre key={slot.tipo} eventoId={eventoId} slot={slot}
                docs={slotDocs} onSubido={onSubido} onEliminado={onEliminado}
                esAdmin={puedeFirmar} evento={evento}
                onCierre={campos => setEvento(ev => ev ? { ...ev, ...campos } : ev)} />
            )
          }
          return (
            <SlotDocumento key={slot.tipo} eventoId={eventoId} slot={slot}
              docs={slotDocs} onSubido={onSubido} onEliminado={onEliminado}
              multiple={slot.tipo === 'OTRO'}
              extra={slot.tipo === 'PLANILLA' ? (
                <Link href={`${basePath}/planilla`}
                  className="text-xs px-3 py-1.5 rounded-xl border-2 border-gray-200 text-gray-600 hover:border-gray-400 font-medium transition-all whitespace-nowrap">
                  📄 Generar de asignados
                </Link>
              ) : null}
            />
          )
        })}
      </div>

      <SeccionCuentaBancaria eventoId={eventoId} form={form} setForm={setForm} />

      <SeccionFormulario eventoId={eventoId} form={form} setForm={setForm} basePath={basePath} />
    </div>
  )
}

/* ------------------------------ Contrato ------------------------------ */

function SeccionContrato({ eventoId, contrato, onChange, puedeFirmar }: {
  eventoId: string
  contrato: Contrato | null
  onChange: (c: Contrato | null) => void
  puedeFirmar: boolean
}) {
  const fileRef = useRef<HTMLInputElement>(null)
  const [subiendo,     setSubiendo]     = useState(false)
  const [eliminando,   setEliminando]   = useState(false)
  const [mostrarFirma, setMostrarFirma] = useState(false)
  const [verFirma,     setVerFirma]     = useState(false)
  const [error,        setError]        = useState('')

  const MAX_CONTRATO_BYTES = 4.4 * 1024 * 1024 // margen bajo el límite de la función serverless (4.5 MB)

  async function subir(file: File) {
    if (file.type !== 'application/pdf') { setError('El contrato debe ser un PDF'); return }
    if (file.size > MAX_CONTRATO_BYTES) {
      setError(`El PDF pesa ${(file.size / 1024 / 1024).toFixed(1)} MB; el máximo permitido es ~4.4 MB. Comprímelo (por ejemplo con un compresor de PDF en línea) e inténtalo de nuevo.`)
      return
    }
    setSubiendo(true); setError('')
    try {
      // El PDF va como body binario (no base64): codificarlo en base64 le
      // agrega ~33% de peso y hacía que contratos de varios MB chocaran con
      // el límite de la función serverless.
      const res = await fetch(`/api/eventos/${eventoId}/contrato`, {
        method:  'POST',
        headers: { 'Content-Type': 'application/pdf', 'X-File-Name': encodeURIComponent(file.name) },
        body: file,
      })
      // La respuesta puede no ser JSON si la plataforma rechazó el request
      // antes de llegar a nuestro código (p. ej. por tamaño).
      let data: { error?: string } = {}
      try { data = await res.json() } catch { data = { error: `Error del servidor (${res.status}). Si el PDF es grande, intenta comprimirlo.` } }
      if (!res.ok) { setError(data.error ?? 'Error al subir'); return }
      onChange(data as unknown as Contrato)
    } catch {
      setError('Error de conexión')
    } finally { setSubiendo(false) }
  }

  async function eliminar() {
    if (!confirm('¿Eliminar el contrato de este evento? Se borrará el archivo y, si estaba firmado, la firma también.')) return
    setEliminando(true); setError('')
    try {
      const res  = await fetch(`/api/eventos/${eventoId}/contrato`, { method: 'DELETE' })
      const data = await res.json()
      if (!res.ok) { setError(data.error ?? 'Error al eliminar'); return }
      onChange(null)
    } catch {
      setError('Error de conexión')
    } finally { setEliminando(false) }
  }

  const firmado = contrato?.estado === 'FIRMADO'

  return (
    <div className={`card p-5 border-2 ${firmado ? 'border-green-200' : contrato ? 'border-amber-200' : 'border-gray-200'}`}>
      <div className="flex items-center justify-between mb-3">
        <p className="text-sm font-semibold text-gray-500 uppercase tracking-wide">📝 Contrato del evento</p>
        {contrato && (
          <span className={`text-xs font-bold px-3 py-1 rounded-full ${
            firmado ? 'bg-green-100 text-green-700' : 'bg-amber-100 text-amber-700'
          }`}>
            {firmado ? '✅ Firmado' : '⏳ Pendiente de firma'}
          </span>
        )}
      </div>

      {!contrato ? (
        <div>
          <p className="text-sm text-gray-500 mb-3">
            Sube el contrato del evento (PDF). Se notificará al administrador para que lo firme y,
            una vez firmado, se avisa a operaciones y contabilidad.
          </p>
          <button onClick={() => fileRef.current?.click()} disabled={subiendo} className="btn-primary text-sm">
            {subiendo ? '📤 Subiendo...' : '📤 Subir contrato (PDF)'}
          </button>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="flex items-center gap-3 bg-gray-50 rounded-xl px-4 py-3">
            <span className="text-lg">📄</span>
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium text-gray-900 truncate">{contrato.archivoNombre}</p>
              <p className="text-xs text-gray-400">
                Subido por {contrato.subidoPor.name ?? contrato.subidoPor.email} · {new Date(contrato.createdAt).toLocaleDateString('es-PA')}
                {firmado && contrato.firmadoPor && (
                  <> · Firmado por {contrato.firmadoPor.name ?? contrato.firmadoPor.email} el {new Date(contrato.firmadoAt!).toLocaleString('es-PA')}</>
                )}
              </p>
            </div>
            <a href={verUrl(contrato.archivoPath)} target="_blank" rel="noopener noreferrer"
              className="text-xs text-blue-500 hover:underline shrink-0">Ver original</a>
            {contrato.firmadoPath && (
              <a href={verUrl(contrato.firmadoPath)} target="_blank" rel="noopener noreferrer"
                className="text-xs font-semibold text-green-600 hover:underline shrink-0">Ver firmado</a>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {!firmado && puedeFirmar && (
              <button onClick={() => setMostrarFirma(true)} className="btn-primary text-sm">
                ✍️ Firmar contrato
              </button>
            )}
            {!firmado && !puedeFirmar && (
              <span className="text-xs text-amber-600 font-medium">
                ⏳ El gerente general firmará este contrato — ya fue notificado.
              </span>
            )}
            <button onClick={() => fileRef.current?.click()} disabled={subiendo}
              className="text-xs px-3 py-1.5 rounded-xl border-2 border-gray-200 text-gray-600 hover:border-gray-400 font-medium transition-all">
              {subiendo ? 'Subiendo...' : firmado ? '🔄 Subir nueva versión (reinicia firma)' : '🔄 Reemplazar PDF'}
            </button>
            <button onClick={eliminar} disabled={eliminando}
              className="text-xs px-3 py-1.5 rounded-xl border-2 border-red-100 text-red-500 hover:border-red-300 hover:bg-red-50 font-medium transition-all">
              {eliminando ? 'Eliminando...' : '🗑 Eliminar contrato'}
            </button>
            {puedeFirmar && (
              <button onClick={() => setVerFirma(v => !v)}
                className="text-xs text-gray-500 hover:text-gray-800 underline">
                {verFirma ? 'Ocultar mi firma' : '✒️ Mi firma'}
              </button>
            )}
          </div>
        </div>
      )}

      {!contrato && puedeFirmar && (
        <button onClick={() => setVerFirma(v => !v)}
          className="text-xs text-gray-500 hover:text-gray-800 underline mt-3 block">
          {verFirma ? 'Ocultar mi firma' : '✒️ Mi firma'}
        </button>
      )}

      {verFirma && puedeFirmar && <div className="mt-4"><FirmaPad /></div>}
      {error && <p className="text-red-500 text-sm mt-3">{error}</p>}

      <input ref={fileRef} type="file" accept=".pdf" className="hidden"
        onChange={e => { const f = e.target.files?.[0]; if (f) subir(f); e.target.value = '' }} />

      {mostrarFirma && contrato && puedeFirmar && (
        <FirmarContrato
          eventoId={eventoId}
          pdfPath={contrato.archivoPath}
          onCerrar={() => setMostrarFirma(false)}
          onFirmado={c => { onChange(c as Contrato); setMostrarFirma(false) }}
        />
      )}
    </div>
  )
}

/* --------------------------- Slot de documento --------------------------- */

function SlotDocumento({ eventoId, slot, docs, onSubido, onEliminado, extra, multiple = false }: {
  eventoId: string
  slot: { tipo: string; icono: string; titulo: string; nota: string }
  docs: EventoDoc[]
  onSubido: (doc: EventoDoc) => void
  onEliminado: (docId: string) => void
  extra?: React.ReactNode
  multiple?: boolean
}) {
  const fileRef = useRef<HTMLInputElement>(null)
  const [subiendo, setSubiendo] = useState(false)
  const [progreso, setProgreso] = useState('')
  const [error,    setError]    = useState('')

  // Sube uno por uno (cada request debe quedar bajo el límite de Vercel);
  // si alguno falla, se siguen subiendo los demás y se listan los errores.
  async function subir(files: File[]) {
    setSubiendo(true); setError('')
    const errores: string[] = []
    for (let i = 0; i < files.length; i++) {
      if (files.length > 1) setProgreso(`${i + 1}/${files.length}`)
      const { doc, error } = await subirDocumento(eventoId, slot.tipo, files[i])
      if (doc) onSubido(doc)
      else errores.push(files.length > 1 ? `${files[i].name}: ${error ?? 'Error al subir'}` : (error ?? 'Error al subir'))
    }
    setError(errores.join(' · '))
    setProgreso(''); setSubiendo(false)
  }

  async function eliminar(docId: string) {
    if (!confirm('¿Eliminar este documento?')) return
    const res = await fetch(`/api/eventos/${eventoId}/documentos`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ documentoId: docId }),
    })
    if (res.ok) onEliminado(docId)
  }

  return (
    <div className="card p-4">
      <div className="flex items-center gap-3">
        <span className="text-xl shrink-0">{docs.length > 0 ? '✅' : slot.icono}</span>
        <div className="flex-1 min-w-0">
          <p className="text-sm font-semibold text-gray-900">{slot.titulo}</p>
          <p className="text-xs text-gray-400">{slot.nota}</p>
        </div>
        {extra}
        <button onClick={() => fileRef.current?.click()} disabled={subiendo}
          className="text-xs px-3 py-1.5 rounded-xl border-2 border-gray-200 text-gray-600 hover:border-gray-400 font-medium transition-all whitespace-nowrap">
          {subiendo ? `📤 Subiendo${progreso ? ` ${progreso}` : ''}...` : multiple ? '📤 Subir archivos' : '📤 Subir'}
        </button>
      </div>

      {docs.length > 0 && (
        <div className="mt-3 space-y-1.5">
          {docs.map(doc => (
            <div key={doc.id} className="flex items-center gap-3 bg-gray-50 rounded-lg px-3 py-2">
              <p className="flex-1 text-xs text-gray-700 truncate">
                {doc.archivoNombre} · {new Date(doc.createdAt).toLocaleDateString('es-PA')} · {doc.subidoPor.name ?? doc.subidoPor.email}
              </p>
              <a href={verUrl(doc.archivoPath)} target="_blank" rel="noopener noreferrer"
                className="text-xs text-blue-500 hover:underline shrink-0">Ver</a>
              <button onClick={() => eliminar(doc.id)} className="text-xs text-red-400 hover:text-red-600 shrink-0">✕</button>
            </div>
          ))}
        </div>
      )}

      {error && <p className="text-red-500 text-xs mt-2">{error}</p>}
      <input ref={fileRef} type="file" accept=".pdf,.doc,.docx,.png,.jpg,.jpeg,.webp" className="hidden" multiple={multiple}
        onChange={e => { const fs = Array.from(e.target.files ?? []); if (fs.length) subir(fs); e.target.value = '' }} />
    </div>
  )
}

/* ------------------------------ Logística ------------------------------ */

function SlotLogistica({ eventoId, slot, aplica, docs, onSubido, onEliminado, onAplica }: {
  eventoId: string
  slot: { tipo: string; icono: string; titulo: string; nota: string }
  aplica: boolean | null
  docs: EventoDoc[]
  onSubido: (doc: EventoDoc) => void
  onEliminado: (docId: string) => void
  onAplica: (aplica: boolean) => void
}) {
  const fileRef = useRef<HTMLInputElement>(null)
  const [subiendo,  setSubiendo]  = useState(false)
  const [guardando, setGuardando] = useState(false)
  const [error,     setError]     = useState('')

  async function setAplica(v: boolean) {
    setGuardando(true); setError('')
    try {
      const res = await fetch(`/api/eventos/${eventoId}/logistica`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ aplica: v }),
      })
      if (!res.ok) { const d = await res.json(); setError(d.error ?? 'Error'); return }
      onAplica(v)
    } catch { setError('Error de conexión') } finally { setGuardando(false) }
  }

  async function subir(file: File) {
    setSubiendo(true); setError('')
    const { doc, error } = await subirDocumento(eventoId, 'LOGISTICA', file)
    if (doc) onSubido(doc); else setError(error ?? 'Error al subir')
    setSubiendo(false)
  }

  async function eliminar(docId: string) {
    if (!confirm('¿Eliminar este documento?')) return
    const res = await fetch(`/api/eventos/${eventoId}/documentos`, {
      method: 'DELETE', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ documentoId: docId }),
    })
    if (res.ok) onEliminado(docId)
  }

  return (
    <div className="card p-4">
      <div className="flex items-center gap-3">
        <span className="text-xl shrink-0">{aplica === true ? '🚚' : aplica === false ? '🚫' : slot.icono}</span>
        <div className="flex-1 min-w-0">
          <p className="text-sm font-semibold text-gray-900">{slot.titulo}</p>
          <p className="text-xs text-gray-400">{slot.nota}</p>
        </div>
        <div className="flex gap-1 bg-gray-100 rounded-xl p-1 shrink-0">
          <button onClick={() => setAplica(true)} disabled={guardando}
            className={`text-xs px-3 py-1 rounded-lg font-medium transition-all ${aplica === true ? 'bg-white shadow-sm text-green-700' : 'text-gray-500 hover:text-gray-700'}`}>Aplica</button>
          <button onClick={() => setAplica(false)} disabled={guardando}
            className={`text-xs px-3 py-1 rounded-lg font-medium transition-all ${aplica === false ? 'bg-white shadow-sm text-gray-700' : 'text-gray-500 hover:text-gray-700'}`}>No aplica</button>
        </div>
      </div>

      {aplica === null && <p className="text-xs text-amber-600 mt-2">Indica si la logística aplica a este evento.</p>}
      {aplica === false && <p className="text-xs text-gray-400 mt-2">Marcado como <span className="font-medium">no aplica</span>.</p>}
      {aplica === true && (
        <div className="mt-3">
          <button onClick={() => fileRef.current?.click()} disabled={subiendo}
            className="text-xs px-3 py-1.5 rounded-xl border-2 border-gray-200 text-gray-600 hover:border-gray-400 font-medium transition-all">
            {subiendo ? '📤 Subiendo...' : '📤 Subir documento de logística'}
          </button>
          {docs.length > 0 && (
            <div className="mt-2 space-y-1.5">
              {docs.map(doc => (
                <div key={doc.id} className="flex items-center gap-3 bg-gray-50 rounded-lg px-3 py-2">
                  <p className="flex-1 text-xs text-gray-700 truncate">{doc.archivoNombre} · {new Date(doc.createdAt).toLocaleDateString('es-PA')}</p>
                  <a href={verUrl(doc.archivoPath)} target="_blank" rel="noopener noreferrer" className="text-xs text-blue-500 hover:underline shrink-0">Ver</a>
                  <button onClick={() => eliminar(doc.id)} className="text-xs text-red-400 hover:text-red-600 shrink-0">✕</button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
      {error && <p className="text-red-500 text-xs mt-2">{error}</p>}
      <input ref={fileRef} type="file" accept=".pdf,.doc,.docx,.png,.jpg,.jpeg,.webp" className="hidden"
        onChange={e => { const f = e.target.files?.[0]; if (f) subir(f); e.target.value = '' }} />
    </div>
  )
}

/* ------------------------------- Cierre ------------------------------- */

function SlotCierre({ eventoId, slot, docs, onSubido, onEliminado, esAdmin, evento, onCierre }: {
  eventoId: string
  slot: { tipo: string; icono: string; titulo: string; nota: string }
  docs: EventoDoc[]
  onSubido: (doc: EventoDoc) => void
  onEliminado: (docId: string) => void
  esAdmin: boolean
  evento: EventoExp | null
  onCierre: (campos: Partial<EventoExp>) => void
}) {
  const fileRef = useRef<HTMLInputElement>(null)
  const [subiendo,   setSubiendo]   = useState(false)
  const [comentario, setComentario] = useState(evento?.cierreComentario ?? '')
  const [guardando,  setGuardando]  = useState(false)
  const [aprobando,  setAprobando]  = useState(false)
  const [error,      setError]      = useState('')
  const [msg,        setMsg]        = useState('')

  useEffect(() => { setComentario(evento?.cierreComentario ?? '') }, [evento?.cierreComentario])

  async function subir(file: File) {
    setSubiendo(true); setError('')
    const { doc, error } = await subirDocumento(eventoId, 'CIERRE', file)
    if (doc) onSubido(doc); else setError(error ?? 'Error al subir')
    setSubiendo(false)
  }

  async function eliminar(docId: string) {
    if (!confirm('¿Eliminar este documento?')) return
    const res = await fetch(`/api/eventos/${eventoId}/documentos`, {
      method: 'DELETE', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ documentoId: docId }),
    })
    if (res.ok) onEliminado(docId)
  }

  async function guardarComentario() {
    setGuardando(true); setError(''); setMsg('')
    try {
      const res = await fetch(`/api/eventos/${eventoId}/cierre`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ comentario }),
      })
      const data = await res.json()
      if (!res.ok) { setError(data.error ?? 'Error'); return }
      onCierre({ cierreComentario: data.cierreComentario })
      setMsg('✅ Guardado')
    } catch { setError('Error de conexión') } finally { setGuardando(false) }
  }

  async function toggleAprobado() {
    const nuevo = !(evento?.cierreAprobado)
    if (nuevo && !confirm('¿Aprobar el cierre de este evento?')) return
    setAprobando(true); setError(''); setMsg('')
    try {
      const res = await fetch(`/api/eventos/${eventoId}/cierre`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ aprobado: nuevo }),
      })
      const data = await res.json()
      if (!res.ok) { setError(data.error ?? 'Error'); return }
      onCierre({ cierreAprobado: data.cierreAprobado, cierreAprobadoPor: data.cierreAprobadoPor, cierreAprobadoEn: data.cierreAprobadoEn })
    } catch { setError('Error de conexión') } finally { setAprobando(false) }
  }

  const aprobado = Boolean(evento?.cierreAprobado)

  return (
    <div className={`card p-4 border-2 ${aprobado ? 'border-green-200' : 'border-gray-200'}`}>
      <div className="flex items-center gap-3">
        <span className="text-xl shrink-0">{aprobado ? '✅' : slot.icono}</span>
        <div className="flex-1 min-w-0">
          <p className="text-sm font-semibold text-gray-900">{slot.titulo}</p>
          <p className="text-xs text-gray-400">{slot.nota}</p>
        </div>
        <span className={`text-xs font-bold px-3 py-1 rounded-full shrink-0 ${aprobado ? 'bg-green-100 text-green-700' : 'bg-amber-100 text-amber-700'}`}>
          {aprobado ? '✅ Aprobado' : 'Pendiente'}
        </span>
        <button onClick={() => fileRef.current?.click()} disabled={subiendo}
          className="text-xs px-3 py-1.5 rounded-xl border-2 border-gray-200 text-gray-600 hover:border-gray-400 font-medium transition-all whitespace-nowrap">
          {subiendo ? '📤 Subiendo...' : '📤 Subir'}
        </button>
      </div>

      {docs.length > 0 && (
        <div className="mt-3 space-y-1.5">
          {docs.map(doc => (
            <div key={doc.id} className="flex items-center gap-3 bg-gray-50 rounded-lg px-3 py-2">
              <p className="flex-1 text-xs text-gray-700 truncate">{doc.archivoNombre} · {new Date(doc.createdAt).toLocaleDateString('es-PA')}</p>
              <a href={verUrl(doc.archivoPath)} target="_blank" rel="noopener noreferrer" className="text-xs text-blue-500 hover:underline shrink-0">Ver</a>
              <button onClick={() => eliminar(doc.id)} className="text-xs text-red-400 hover:text-red-600 shrink-0">✕</button>
            </div>
          ))}
        </div>
      )}

      {/* Comentario y aprobación (admin) */}
      <div className="mt-3">
        <label className="label">Comentario del cierre {!esAdmin && '(lo escribe el admin)'}</label>
        {esAdmin ? (
          <>
            <textarea className="input" rows={2} value={comentario} onChange={e => setComentario(e.target.value)}
              placeholder="Comentario del administrador sobre el cierre..." />
            <div className="flex flex-wrap items-center gap-3 mt-2">
              <button onClick={guardarComentario} disabled={guardando}
                className="text-xs px-3 py-1.5 rounded-xl border-2 border-gray-200 text-gray-600 hover:border-gray-400 font-medium">
                {guardando ? 'Guardando...' : '💾 Guardar comentario'}
              </button>
              <button onClick={toggleAprobado} disabled={aprobando}
                className={`text-xs px-3 py-1.5 rounded-xl font-semibold border-2 transition-all ${aprobado ? 'border-gray-200 text-gray-500 hover:border-gray-400' : 'border-green-300 bg-green-50 text-green-700 hover:border-green-500'}`}>
                {aprobando ? '...' : aprobado ? '↩️ Quitar aprobación' : '✅ Cierre aprobado'}
              </button>
              {msg && <span className="text-xs text-green-600">{msg}</span>}
            </div>
          </>
        ) : (
          <p className="text-sm text-gray-600 bg-gray-50 rounded-lg px-3 py-2">
            {evento?.cierreComentario || <span className="text-gray-300">Sin comentario del admin aún.</span>}
          </p>
        )}
      </div>

      {aprobado && evento?.cierreAprobadoPor && (
        <p className="text-xs text-green-600 mt-2">
          Aprobado por {evento.cierreAprobadoPor}{evento.cierreAprobadoEn ? ` · ${new Date(evento.cierreAprobadoEn).toLocaleString('es-PA')}` : ''}
        </p>
      )}
      {error && <p className="text-red-500 text-xs mt-2">{error}</p>}
      <input ref={fileRef} type="file" accept=".pdf,.doc,.docx,.png,.jpg,.jpeg,.webp" className="hidden"
        onChange={e => { const f = e.target.files?.[0]; if (f) subir(f); e.target.value = '' }} />
    </div>
  )
}

/* ---------------------------- Cuenta bancaria ---------------------------- */

const NUEVO_BANCO = '__nuevo__'

function SeccionCuentaBancaria({ eventoId, form, setForm }: {
  eventoId: string
  form: Formulario
  setForm: React.Dispatch<React.SetStateAction<Formulario>>
}) {
  const [bancos,       setBancos]       = useState<string[]>([])
  const [agregando,    setAgregando]    = useState(false)
  const [nuevoBanco,   setNuevoBanco]   = useState('')
  const [guardandoBco, setGuardandoBco] = useState(false)
  const [guardando,    setGuardando]    = useState(false)
  const [mensaje,      setMensaje]      = useState('')
  const [error,        setError]        = useState('')

  useEffect(() => {
    fetch('/api/bancos').then(r => r.json()).then(d => { if (Array.isArray(d)) setBancos(d) }).catch(() => {})
  }, [])

  // Si el evento ya tenía un banco guardado que no está en la lista, igual se muestra
  const opciones = form.banco && !bancos.includes(form.banco) ? [form.banco, ...bancos] : bancos

  const set = (campo: keyof Formulario) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
    setMensaje('')
    setForm(prev => ({ ...prev, [campo]: e.target.value }))
  }

  function elegirBanco(e: React.ChangeEvent<HTMLSelectElement>) {
    if (e.target.value === NUEVO_BANCO) { setAgregando(true); return }
    setAgregando(false)
    set('banco')(e)
  }

  async function agregarBanco() {
    if (!nuevoBanco.trim()) return
    setGuardandoBco(true); setError('')
    try {
      const res  = await fetch('/api/bancos', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nombre: nuevoBanco }),
      })
      const data = await res.json()
      if (!res.ok) { setError(data.error ?? 'Error al agregar el banco'); return }
      setBancos(prev => prev.includes(data.nombre) ? prev : [...prev, data.nombre].sort((a, b) => a.localeCompare(b, 'es')))
      setForm(prev => ({ ...prev, banco: data.nombre }))
      setNuevoBanco(''); setAgregando(false); setMensaje('')
    } catch { setError('Error de conexión') } finally { setGuardandoBco(false) }
  }

  async function guardar() {
    if (!form.banco || !form.tipoCuenta || !form.numeroCuenta.trim() || !form.nombreCuenta.trim()) {
      setError('Completa banco, tipo, número y nombre de la cuenta'); return
    }
    setGuardando(true); setError(''); setMensaje('')
    try {
      const res  = await fetch(`/api/eventos/${eventoId}/formulario`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          banco: form.banco, tipoCuenta: form.tipoCuenta,
          numeroCuenta: form.numeroCuenta, nombreCuenta: form.nombreCuenta,
        }),
      })
      const data = await res.json()
      if (!res.ok) { setError(data.error ?? 'Error al guardar'); return }
      setMensaje('✅ Cuenta guardada')
    } catch { setError('Error de conexión') } finally { setGuardando(false) }
  }

  return (
    <div className="card p-5">
      <p className="text-sm font-semibold text-gray-500 uppercase tracking-wide mb-4">🏦 Cuenta bancaria</p>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label className="label">Nombre del banco</label>
          <select className="input" value={agregando ? NUEVO_BANCO : form.banco} onChange={elegirBanco}>
            <option value="">— Seleccionar —</option>
            {opciones.map(b => <option key={b} value={b}>{b}</option>)}
            <option value={NUEVO_BANCO}>➕ Agregar otro banco…</option>
          </select>
          {agregando && (
            <div className="flex gap-2 mt-2">
              <input className="input" autoFocus placeholder="Nombre del banco" value={nuevoBanco}
                onChange={e => setNuevoBanco(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); agregarBanco() } }} />
              <button onClick={agregarBanco} disabled={guardandoBco || !nuevoBanco.trim()}
                className="text-xs px-3 py-1.5 rounded-xl border-2 border-gray-200 text-gray-600 hover:border-gray-400 font-medium whitespace-nowrap">
                {guardandoBco ? '...' : 'Agregar'}
              </button>
              <button onClick={() => { setAgregando(false); setNuevoBanco('') }}
                className="text-xs text-gray-400 hover:text-gray-600">✕</button>
            </div>
          )}
        </div>
        <div>
          <label className="label">Tipo de cuenta</label>
          <select className="input" value={form.tipoCuenta} onChange={set('tipoCuenta')}>
            <option value="">— Seleccionar —</option>
            <option value="CORRIENTE">Corriente</option>
            <option value="AHORRO">Ahorro</option>
          </select>
        </div>
        <div>
          <label className="label">Número de cuenta</label>
          <input className="input" inputMode="numeric" value={form.numeroCuenta} onChange={set('numeroCuenta')} />
        </div>
        <div>
          <label className="label">Nombre de la cuenta</label>
          <input className="input" placeholder="Titular de la cuenta" value={form.nombreCuenta} onChange={set('nombreCuenta')} />
        </div>
      </div>

      <div className="flex items-center gap-3 mt-4">
        <button onClick={guardar} disabled={guardando} className="btn-primary text-sm">
          {guardando ? 'Guardando...' : '💾 Guardar cuenta'}
        </button>
        {mensaje && <span className="text-sm text-green-600">{mensaje}</span>}
        {error && <span className="text-sm text-red-500">{error}</span>}
      </div>
    </div>
  )
}

/* ------------------------ Formulario comprobantes ------------------------ */

function SeccionFormulario({ eventoId, form, setForm, basePath }: {
  eventoId: string
  form: Formulario
  setForm: React.Dispatch<React.SetStateAction<Formulario>>
  basePath: string
}) {
  const [extrayendo, setExtrayendo] = useState(false)
  const [guardando,  setGuardando]  = useState(false)
  const [mensaje,    setMensaje]    = useState('')
  const [error,      setError]      = useState('')

  const set = (campo: keyof Formulario) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setForm(prev => ({ ...prev, [campo]: e.target.value }))

  async function llenarConIA() {
    setExtrayendo(true); setError(''); setMensaje('')
    try {
      const res  = await fetch(`/api/eventos/${eventoId}/formulario/extract`, { method: 'POST' })
      const data = await res.json()
      if (!res.ok) { setError(data.error ?? 'Error al extraer'); return }
      setForm(prev => ({
        ...prev,
        ...Object.fromEntries(Object.entries(data).filter(([k, v]) => k in FORM_VACIO && v != null)),
      }))
      setMensaje('🤖 Datos extraídos — revisa y guarda')
    } catch {
      setError('Error de conexión')
    } finally { setExtrayendo(false) }
  }

  async function guardar() {
    setGuardando(true); setError(''); setMensaje('')
    try {
      const res  = await fetch(`/api/eventos/${eventoId}/formulario`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form),
      })
      const data = await res.json()
      if (!res.ok) { setError(data.error ?? 'Error al guardar'); return }
      setMensaje('✅ Formulario guardado')
    } catch {
      setError('Error de conexión')
    } finally { setGuardando(false) }
  }

  return (
    <div className="card p-5">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <p className="text-sm font-semibold text-gray-500 uppercase tracking-wide">📋 Formulario comprobantes electrónicos</p>
        <div className="flex items-center gap-2">
          <button onClick={llenarConIA} disabled={extrayendo}
            className="text-xs px-3 py-1.5 rounded-xl border-2 border-violet-200 bg-violet-50 text-violet-700 hover:border-violet-400 font-semibold transition-all">
            {extrayendo ? '🤖 Leyendo documentos...' : '🤖 Llenar con IA'}
          </button>
          <Link href={`${basePath}/formulario`}
            className="text-xs px-3 py-1.5 rounded-xl border-2 border-gray-200 text-gray-600 hover:border-gray-400 font-medium transition-all">
            🖨 Imprimir
          </Link>
        </div>
      </div>

      <p className="text-xs text-gray-400 mb-4">
        La IA llena estos datos leyendo el aviso de operaciones y la cédula del representante legal que subas arriba.
        Revisa, guarda e imprime para mandar a firmar.
      </p>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div><label className="label">Razón social</label><input className="input" value={form.razonSocial} onChange={set('razonSocial')} /></div>
        <div><label className="label">Nombre comercial</label><input className="input" value={form.nombreComercial} onChange={set('nombreComercial')} /></div>
        <div><label className="label">RUC y DV</label><input className="input" placeholder="8-905-966 DV43" value={form.rucDv} onChange={set('rucDv')} /></div>
        <div><label className="label">Teléfonos</label><input className="input" value={form.telefonos} onChange={set('telefonos')} /></div>
        <div className="sm:col-span-2"><label className="label">Dirección completa</label><input className="input" value={form.direccion} onChange={set('direccion')} /></div>
        <div><label className="label">Provincia</label><input className="input" value={form.provincia} onChange={set('provincia')} /></div>
        <div><label className="label">Distrito</label><input className="input" value={form.distrito} onChange={set('distrito')} /></div>
        <div><label className="label">Corregimiento</label><input className="input" value={form.corregimiento} onChange={set('corregimiento')} /></div>
        <div>
          <label className="label">Organización jurídica</label>
          <select className="input" value={form.organizacion} onChange={set('organizacion')}>
            <option value="">— Seleccionar —</option>
            <option value="JURIDICA">Persona jurídica</option>
            <option value="NATURAL">Persona natural</option>
          </select>
        </div>
        <div className="sm:col-span-2"><label className="label">Correo electrónico de envío</label><input className="input" type="email" value={form.correoEnvio} onChange={set('correoEnvio')} /></div>
      </div>

      <div className="flex items-center gap-3 mt-4">
        <button onClick={guardar} disabled={guardando} className="btn-primary text-sm">
          {guardando ? 'Guardando...' : '💾 Guardar formulario'}
        </button>
        {mensaje && <span className="text-sm text-green-600">{mensaje}</span>}
        {error && <span className="text-sm text-red-500">{error}</span>}
      </div>
    </div>
  )
}
