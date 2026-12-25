import type { Peer } from 'crossws'

// The first Live Calls frame can exceed the normal queue budget by itself.
// Charge only its remaining bytes to a separate allowance. Subsequent
// frames are still bounded, even during repeated subscribe/unsubscribe.
export function createLiveSender(peer:Pick<Peer,'websocket'|'send'>) {
  let snapshotBytes = 0
  let otherBytes = 0
  return (payload:string|Buffer, pcap=false, snapshot=false) => {
    const queued = peer.websocket.bufferedAmount ?? 0
    // FIFO: bytes drained since our previous send reduce the allowance first.
    snapshotBytes = Math.max(0,Math.min(snapshotBytes,queued-otherBytes))
    const limit = (pcap ? 12 : 1)*1024*1024
    if (queued-snapshotBytes > limit || (snapshot && queued > limit))
      throw new Error('Slow receiver')
    peer.send(payload)
    if (snapshot || snapshotBytes) {
      const after = peer.websocket.bufferedAmount ?? 0
      if (snapshot) snapshotBytes = Math.max(0,after-queued)
      otherBytes = Math.max(0,after-snapshotBytes)
    }
  }
}
