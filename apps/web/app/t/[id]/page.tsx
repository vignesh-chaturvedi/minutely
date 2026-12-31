import { isRoomId } from '@minutely/protocol'
import { notFound } from 'next/navigation'
import { TranscriptPage } from '../../../components/TranscriptPage'

export default async function Page({ params }: PageProps<'/t/[id]'>) {
  const { id } = await params
  if (!isRoomId(id)) notFound()
  return <TranscriptPage key={id} id={id} syncUrl={process.env.SYNC_URL ?? 'ws://localhost:1234'} />
}
