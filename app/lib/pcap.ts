// The sensor helper returns classic little-endian Ethernet PCAP (microseconds).
// Only reorder whole records, including the original captured and wire lengths.
const maxPacket = 1024 * 1024
const blockSize = 4 * maxPacket

type Packet = { time: number, start: number, end: number }
type Run = { data: Blob, start: number, end: number }
export type Capture = { header: Uint8Array<ArrayBuffer>, snaplen: number, runs: Run[], count: number }

function invalid(): never { throw new Error('Invalid capture') }

function packet(view: DataView, start: number): Packet {
  const sec = view.getUint32(start, true)
  const usec = view.getUint32(start + 4, true)
  const length = view.getUint32(start + 8, true)
  const wire = view.getUint32(start + 12, true)
  if (usec >= 1000000 || length > maxPacket || length > wire) invalid()
  return { time: sec * 1000000 + usec, start, end: start + 16 + length }
}

// Validate a whole leg before including any of it. Sort out-of-order blocks
// locally, keeping the index bounded even for long recordings.
export async function inspectCapture(file: Blob): Promise<Capture> {
  const header = new Uint8Array(await file.slice(0, 24).arrayBuffer())
  const info = new DataView(header.buffer)
  if (file.size < 40 || info.getUint32(0, true) !== 0xa1b2c3d4 ||
      info.getUint16(4, true) !== 2 || info.getUint16(6, true) !== 4 || info.getUint32(20, true) !== 1) invalid()
  const runs: Run[] = []
  let count = 0
  for (let offset = 24; offset < file.size;) {
    const bytes = new Uint8Array(await file.slice(offset, offset + blockSize).arrayBuffer())
    const view = new DataView(bytes.buffer)
    const packets: Packet[] = []
    let pos = 0
    let sorted = true
    while (pos + 16 <= bytes.length) {
      const current = packet(view, pos)
      if (current.end > bytes.length) break
      if (packets.length && current.time < packets[packets.length - 1]!.time) sorted = false
      packets.push(current)
      pos = current.end
    }
    if (!pos) invalid()
    count += packets.length
    let data: Blob
    if (sorted) data = file.slice(offset, offset + pos)
    else {
      packets.sort((a, b) => a.time - b.time)
      const ordered = new Uint8Array(pos)
      let dest = 0
      for (const { start, end } of packets) {
        ordered.set(bytes.subarray(start, end), dest)
        dest += end - start
      }
      data = new Blob([ordered])
    }
    runs.push({ data, start: packets[0]!.time, end: packets[packets.length - 1]!.time })
    offset += pos
  }
  return { header, snaplen: info.getUint32(16, true), runs, count }
}

async function* records(file: Blob) {
  let offset = 0
  while (offset < file.size) {
    const bytes = new Uint8Array(await file.slice(offset, offset + 65536).arrayBuffer())
    const view = new DataView(bytes.buffer)
    let pos = 0
    while (pos + 16 <= bytes.length) {
      const { time, end } = packet(view, pos)
      const data = end > bytes.length
        ? new Uint8Array(await file.slice(offset + pos, offset + end).arrayBuffer())
        : bytes.subarray(pos, end)
      yield { time, data }
      pos = end
    }
    if (!pos) invalid()
    offset += pos
  }
}

type Cursor = { stream: ReturnType<typeof records>, time: number, data: Uint8Array<ArrayBuffer>, index: number }
const before = (a: Cursor, b: Cursor) => a.time < b.time || (a.time === b.time && a.index < b.index)

function siftDown(heap: Cursor[], index: number) {
  for (;;) {
    let child = index * 2 + 1
    if (child >= heap.length) return
    if (heap[child + 1] && before(heap[child + 1]!, heap[child]!)) child++
    if (!before(heap[child]!, heap[index]!)) return
    const old = heap[index]!
    heap[index] = heap[child]!
    heap[child] = old
    index = child
  }
}

export async function mergeCaptures(files: Capture[]) {
  if (!files.length) invalid()
  const largest = files.reduce((a, b) => a.snaplen >= b.snaplen ? a : b)
  const output: BlobPart[] = [largest.header]
  // Non-overlapping intervals can be appended without copying packet payloads.
  const runs = files.flatMap(file => file.runs).map((run, index) => ({ ...run, index }))
    .sort((a, b) => a.start - b.start)
  for (let first = 0; first < runs.length;) {
    let last = first + 1
    let end = runs[first]!.end
    while (last < runs.length && runs[last]!.start <= end) {
      end = Math.max(end, runs[last]!.end)
      last++
    }
    if (last === first + 1) output.push(runs[first]!.data)
    else {
      const heap: Cursor[] = []
      for (let i = first; i < last; i++) {
        const run = runs[i]!
        const stream = records(run.data)
        const head = await stream.next()
        if (head.done) invalid()
        heap.push({ stream, index: run.index, ...head.value })
      }
      for (let i = (heap.length >> 1) - 1; i >= 0; i--) siftDown(heap, i)
      let block = new Uint8Array(blockSize)
      let used = 0
      while (heap.length) {
        const top = heap[0]!
        if (used + top.data.length > block.length) {
          output.push(new Blob([block.subarray(0, used)]))
          block = new Uint8Array(blockSize)
          used = 0
        }
        block.set(top.data, used)
        used += top.data.length
        const next = await top.stream.next()
        if (next.done) {
          const tail = heap.pop()!
          if (heap.length) heap[0] = tail
        } else Object.assign(top, next.value)
        siftDown(heap, 0)
      }
      if (used) output.push(new Blob([block.subarray(0, used)]))
    }
    first = last
  }
  return new Blob(output, { type: 'application/vnd.tcpdump.pcap' })
}
