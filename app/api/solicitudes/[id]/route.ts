export const dynamic = 'force-dynamic'

import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { sendMail, templateRespuestaSolicitud, templateNuevaSolicitud } from '@/lib/mail'
import { sendWhatsApp } from '@/lib/whatsapp'
import { getActiveTenantId } from '@/lib/tenant'
import { puedeAprobar, receptoresSolicitud, receptoresRespuesta } from '@/lib/aprobaciones'

export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'No autorizado' }, { status: 401 })

  const { estado, costoTotal, notaAdmin, tipoTarifa } = await req.json()

  if (estado === 'APROBADA' || estado === 'RECHAZADA') {
    const existente = await prisma.solicitud.findUnique({
      where: { id: params.id },
      select: { evento: { select: { tenants: { select: { tenantId: true } } } } },
    })
    const tenantIds = existente?.evento.tenants.map(t => t.tenantId) ?? []
    if (!(await puedeAprobar(tenantIds, session.user))) {
      return NextResponse.json({ error: 'No autorizado' }, { status: 401 })
    }
  } else if (session.user.role !== 'ADMIN') {
    return NextResponse.json({ error: 'No autorizado' }, { status: 401 })
  }

  let tarifaId: string | undefined
  if (tipoTarifa) {
    const tenantId = getActiveTenantId()
    const tarifa = await prisma.tarifa.findFirst({ where: { tipo: tipoTarifa, tenantId: tenantId ?? null } })
    if (tarifa) tarifaId = tarifa.id
  }

  const solicitud = await prisma.solicitud.update({
    where: { id: params.id },
    data: {
      estado,
      costoTotal,
      notaAdmin,
      ...(tarifaId ? { tarifaId } : {}),
      ...(estado === 'APROBADA' ? {
        aprobadoPorId: session.user.id,
        aprobadoEn:    new Date(),
      } : {}),
    },
    include: {
      evento: { include: { tenants: true } },
      tarifa: true,
      solicitante: { select: { id: true, name: true, email: true, telefono: true } },
      aprobadoPor:  { select: { name: true, email: true } },
    },
  })

  if ((estado === 'APROBADA' || estado === 'RECHAZADA') && session.user.email) {
    const emoji = estado === 'APROBADA' ? '✅' : '❌'
    const texto = estado === 'APROBADA' ? 'aprobada' : 'rechazada'
    const eventoTenantIds = solicitud.evento.tenants.map(t => t.tenantId)
    const destinatarios = await receptoresRespuesta(eventoTenantIds, async () => [solicitud.solicitante])
    const destinatarioEmails = destinatarios.map(d => d.email).filter(Boolean)

    if (destinatarioEmails.length) {
      try {
        await sendMail({
          fromEmail: session.user.email,
          toEmails:  destinatarioEmails,
          subject:   `Tu solicitud fue ${estado === 'APROBADA' ? 'aprobada ✅' : 'rechazada ❌'} — ${solicitud.evento.nombre}`,
          html: templateRespuestaSolicitud({
            solicitanteNombre: solicitud.solicitante.name ?? solicitud.solicitante.email,
            eventoNombre:      solicitud.evento.nombre,
            estado:            estado as 'APROBADA' | 'RECHAZADA',
            funcion:           solicitud.funcion,
            numPersonas:       solicitud.numPersonas,
            costoTotal:        costoTotal ?? null,
            notaAdmin:         notaAdmin ?? null,
            adminNombre:       session.user.name ?? session.user.email ?? '',
          }),
        })
      } catch (err) {
        console.error('[solicitudes/id] Error enviando email:', err)
      }
    }

    for (const destinatario of destinatarios.filter(d => d.telefono)) {
      try {
        const lines = [
          `${emoji} *Magic Dreams Productions*`,
          `La solicitud de personal fue *${texto}*.`,
          ``,
          `*Evento:* ${solicitud.evento.nombre}`,
          `*Función:* ${solicitud.funcion}`,
          `*Personas:* ${solicitud.numPersonas}`,
          ...(estado === 'APROBADA' && costoTotal ? [`*Costo aprobado:* $${Number(costoTotal).toFixed(2)}`] : []),
          ...(notaAdmin ? [`*Nota del admin:* ${notaAdmin}`] : []),
          `*Revisado por:* ${session.user.name ?? session.user.email}`,
        ]
        await sendWhatsApp(destinatario.telefono!, lines.join('\n'))
      } catch (err) {
        console.error('[solicitudes/id] Error enviando WhatsApp:', err)
      }
    }

    // Notificar a usuarios de CONTABILIDAD
    try {
      const contabilidad = await prisma.user.findMany({ where: { role: 'CONTABILIDAD' }, select: { telefono: true, email: true } })
      const msgCont = [
        `📊 *Magic Dreams — Solicitud ${estado === 'APROBADA' ? 'aprobada' : 'rechazada'}*`,
        ``,
        `*Evento:* ${solicitud.evento.nombre}`,
        `*Solicitante:* ${solicitud.solicitante.name ?? solicitud.solicitante.email}`,
        `*Función:* ${solicitud.funcion} (${solicitud.numPersonas} persona(s))`,
        ...(estado === 'APROBADA' && costoTotal ? [`*Costo aprobado:* $${Number(costoTotal).toFixed(2)}`] : []),
        `*Aprobado por:* ${session.user.name ?? session.user.email}`,
      ].join('\n')
      for (const u of contabilidad) {
        if (u.telefono) await sendWhatsApp(u.telefono, msgCont).catch(() => {})
      }
    } catch (err) {
      console.error('[solicitudes/id] Error notificando contabilidad:', err)
    }
  }

  return NextResponse.json(solicitud)
}

// Eliminar solicitud (solo el solicitante dueño y solo si está PENDIENTE; el
// admin en cualquier estado). Al eliminarla se quitan del evento los
// aplicantes asignados por esta solicitud. Si alguno ya tiene asistencia
// registrada, se pide confirmación explícita (?forzar=1) porque esas marcas
// (horas y pago) se borran también.
export async function DELETE(req: Request, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'No autorizado' }, { status: 401 })

  const solicitud = await prisma.solicitud.findUnique({
    where: { id: params.id },
    select: {
      solicitanteId: true, estado: true,
      asignaciones: { select: { id: true, _count: { select: { registros: true } } } },
    },
  })

  if (!solicitud) return NextResponse.json({ error: 'No encontrada' }, { status: 404 })
  if (solicitud.solicitanteId !== session.user.id && session.user.role !== 'ADMIN') {
    return NextResponse.json({ error: 'No autorizado' }, { status: 403 })
  }
  // Admins pueden eliminar en cualquier estado; usuarios solo pueden eliminar PENDIENTE
  if (session.user.role !== 'ADMIN' && solicitud.estado !== 'PENDIENTE') {
    return NextResponse.json({ error: 'Solo se pueden eliminar solicitudes pendientes' }, { status: 400 })
  }

  const asignacionIds = solicitud.asignaciones.map(a => a.id)
  const conAsistencia = solicitud.asignaciones.filter(a => a._count.registros > 0).length
  const forzar = new URL(req.url).searchParams.get('forzar') === '1'
  if (conAsistencia > 0 && !forzar) {
    return NextResponse.json({
      error: `${conAsistencia} de los ${asignacionIds.length} aplicante(s) asignados ya tienen asistencia registrada.`,
      requiereConfirmacion: true, asignados: asignacionIds.length, conAsistencia,
    }, { status: 409 })
  }

  await prisma.$transaction([
    prisma.registroAsistencia.deleteMany({ where: { asignacionId: { in: asignacionIds } } }),
    prisma.asignacionAplicante.deleteMany({ where: { solicitudId: params.id } }),
    prisma.solicitud.delete({ where: { id: params.id } }),
  ])
  return NextResponse.json({ ok: true, aplicantesQuitados: asignacionIds.length })
}

// Reenviar notificación a admins (solicitante reenvía su solicitud pendiente)
export async function POST(req: Request, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'No autorizado' }, { status: 401 })

  const solicitud = await prisma.solicitud.findUnique({
    where: { id: params.id },
    include: { evento: true },
  })

  if (!solicitud) return NextResponse.json({ error: 'No encontrada' }, { status: 404 })
  if (solicitud.solicitanteId !== session.user.id) {
    return NextResponse.json({ error: 'No autorizado' }, { status: 403 })
  }
  if (solicitud.estado !== 'PENDIENTE') {
    return NextResponse.json({ error: 'Solo se pueden reenviar solicitudes pendientes' }, { status: 400 })
  }

  try {
    // Quién recibe se rige por la empresa activa de quien reenvía, no por
    // a cuántas empresas esté etiquetado el evento.
    const activeTenantId = getActiveTenantId()
    const tenantsNotif = activeTenantId ? [activeTenantId] : []
    const admins = await receptoresSolicitud(tenantsNotif, async () => {
      if (!tenantsNotif.length) return []
      return prisma.user.findMany({
        where: { role: 'ADMIN', tenants: { some: { tenantId: { in: tenantsNotif } } } },
        select: { id: true, name: true, email: true, telefono: true },
      })
    })
    const adminEmails = admins.map(a => a.email)
    const fromEmail   = session.user.email
    if (adminEmails.length && fromEmail) {
      await sendMail({
        fromEmail,
        toEmails: adminEmails,
        subject:  `[Reenvío] Solicitud de personal — ${solicitud.evento.nombre}`,
        html: templateNuevaSolicitud({
          solicitanteNombre: session.user.name ?? fromEmail,
          solicitanteEmail:  fromEmail,
          eventoNombre:      solicitud.evento.nombre,
          funcion:           solicitud.funcion,
          numPersonas:       solicitud.numPersonas,
          fechaInicioLabor:  solicitud.fechaInicioLabor?.toISOString() ?? '',
          fechaFinLabor:     solicitud.fechaFinLabor?.toISOString()    ?? '',
          solicitudId:       solicitud.id,
        }),
      })
    }

    const url = process.env.NEXTAUTH_URL ?? ''
    const adminsConPhone = admins.filter(a => a.telefono)
    for (const admin of adminsConPhone) {
      try {
        await sendWhatsApp(
          admin.telefono!,
          `📋 *Magic Dreams — Solicitud de personal (reenvío)*\n\n` +
          `*${session.user.name ?? fromEmail}* solicita personal para *${solicitud.evento.nombre}*.\n` +
          `*Función:* ${solicitud.funcion} · *Personas:* ${solicitud.numPersonas}\n\n` +
          `Revisar y aprobar:\n${url}/admin/solicitudes?tab=personal&id=${solicitud.id}`
        )
      } catch (err) {
        console.error('[solicitudes/id] Error enviando WhatsApp a admin:', err)
      }
    }
  } catch (err) {
    console.error('[solicitudes/id] Error reenviando email:', err)
    return NextResponse.json({ error: 'Error al reenviar' }, { status: 500 })
  }

  return NextResponse.json({ ok: true })
}
