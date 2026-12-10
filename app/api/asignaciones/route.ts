export const dynamic = 'force-dynamic'

import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'

export async function POST(req: Request) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'No autorizado' }, { status: 401 })

  const { aplicanteId, eventoId, solicitudId, funcion } = await req.json()

  // Si no es admin, verificar que la solicitud sea propia y esté aprobada
  if (session.user.role !== 'ADMIN') {
    const solicitud = await prisma.solicitud.findUnique({ where: { id: solicitudId } })
    if (!solicitud) return NextResponse.json({ error: 'Solicitud no encontrada' }, { status: 404 })
    if (solicitud.solicitanteId !== session.user.id) {
      return NextResponse.json({ error: 'No autorizado' }, { status: 403 })
    }
    if (solicitud.estado !== 'APROBADA') {
      return NextResponse.json({ error: 'La solicitud debe estar aprobada' }, { status: 400 })
    }
  }

  const asignacion = await prisma.asignacionAplicante.upsert({
    where: { aplicanteId_eventoId: { aplicanteId, eventoId } },
    update: { funcion, estado: 'ACTIVA', solicitudId },
    create: { aplicanteId, eventoId, solicitudId, funcion },
    include: { aplicante: { select: { id: true, nombreCompleto: true, cedula: true, telefono: true } } },
  })

  return NextResponse.json(asignacion, { status: 201 })
}

// Quitar a un aplicante de un evento. Si ya tiene asistencia registrada, solo
// un ADMIN puede quitarlo y debe confirmarlo explícitamente (forzar: true),
// porque se borran también esas marcas de entrada/salida (horas y pago).
export async function DELETE(req: Request) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'No autorizado' }, { status: 401 })

  const { asignacionId, solicitudId, forzar } = await req.json()
  if (!asignacionId) return NextResponse.json({ error: 'Falta la asignación' }, { status: 400 })

  const asignacion = await prisma.asignacionAplicante.findUnique({
    where: { id: asignacionId },
    select: { solicitudId: true, _count: { select: { registros: true } } },
  })
  if (!asignacion) return NextResponse.json({ error: 'La asignación ya no existe' }, { status: 404 })

  const esAdmin = session.user.role === 'ADMIN'
  // Si no es admin, verificar que la solicitud sea propia
  if (!esAdmin) {
    const solicitud = await prisma.solicitud.findUnique({ where: { id: solicitudId ?? asignacion.solicitudId } })
    if (!solicitud || solicitud.solicitanteId !== session.user.id || solicitud.id !== asignacion.solicitudId) {
      return NextResponse.json({ error: 'No autorizado' }, { status: 403 })
    }
  }

  const registros = asignacion._count.registros
  if (registros > 0) {
    if (!esAdmin) {
      return NextResponse.json({ error: 'Este aplicante ya tiene asistencia registrada; solo un administrador puede quitarlo.' }, { status: 409 })
    }
    if (!forzar) {
      return NextResponse.json({
        error: `Este aplicante tiene ${registros} marca(s) de asistencia en el evento.`,
        requiereConfirmacion: true, registros,
      }, { status: 409 })
    }
  }

  await prisma.$transaction([
    prisma.registroAsistencia.deleteMany({ where: { asignacionId } }),
    prisma.asignacionAplicante.delete({ where: { id: asignacionId } }),
  ])
  return NextResponse.json({ ok: true })
}
