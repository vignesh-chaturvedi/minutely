import type { Peer, Room } from './room.ts'

interface Link {
  isUp: boolean
  /** Ends both sides, each after its own delay, as when a cable is pulled. */
  cut(): void
}

/**
 * A slow and unreliable network between browsers and one room. It delays every
 * message, repeats some of them, and can cut a client off with messages still on
 * the way. It runs on fake timers, so minutes of trouble take milliseconds.
 */
export class SimulatedNetwork {
  readonly #room: Room
  readonly #random: () => number
  readonly #links = new Map<string, Link>()
  readonly #down = new Set<string>()
  readonly counts = { delivered: 0, repeated: 0, lost: 0, cuts: 0 }

  constructor(room: Room, random: () => number) {
    this.#room = room
    this.#random = random
  }

  /** Cuts a client off. Its new connections fail until {@link restore}. */
  cut(client: string): void {
    this.#down.add(client)
    this.#links.get(client)?.cut()
  }

  restore(client: string): void {
    this.#down.delete(client)
  }

  /** The WebSocket class to give to a client. */
  socketFor(client: string): typeof WebSocket {
    const connect = (socket: SimulatedSocket) => this.#connect(client, socket)
    return class extends SimulatedSocket {
      constructor() {
        super()
        connect(this)
      }
    } as unknown as typeof WebSocket
  }

  #delay(max: number): number {
    return Math.floor(this.#random() * max)
  }

  #connect(client: string, socket: SimulatedSocket): void {
    if (this.#down.has(client)) {
      setTimeout(() => socket.end(1006), this.#delay(200))
      return
    }

    const link: Link = {
      isUp: true,
      cut: () => {
        if (!link.isUp) return
        link.isUp = false
        this.counts.cuts += 1
        setTimeout(() => socket.end(1006), this.#delay(500))
        setTimeout(() => this.#room.leave(peer), this.#delay(3_000))
      },
    }
    this.#links.set(client, link)

    const toClient = this.#channel(link, (data) => socket.onmessage?.({ data: data.slice().buffer }))
    const toServer = this.#channel(link, (data) => this.#room.receive(peer, data))
    const peer: Peer = {
      send: toClient,
      close: (code) => {
        link.isUp = false
        socket.end(code)
        this.#room.leave(peer)
      },
    }
    socket.transmit = toServer
    socket.hangUp = () => {
      if (!link.isUp) return
      link.isUp = false
      setTimeout(() => this.#room.leave(peer), this.#delay(200))
    }

    setTimeout(() => {
      if (!link.isUp) return
      this.#room.join(peer, { role: 'edit', linkRole: 'edit' })
      socket.readyState = SimulatedSocket.OPEN
      socket.onopen?.()
    }, this.#delay(200))
  }

  /** One direction of a connection. Like TCP it keeps the order, except for the repeats. */
  #channel(link: Link, deliver: (data: Uint8Array) => void): (data: Uint8Array) => void {
    let lastArrival = 0
    const deliverAt = (time: number, data: Uint8Array, kind: 'delivered' | 'repeated') =>
      setTimeout(() => {
        this.counts[link.isUp ? kind : 'lost'] += 1
        if (link.isUp) deliver(data)
      }, time - Date.now())

    return (data) => {
      lastArrival = Math.max(lastArrival, Date.now() + this.#delay(300))
      deliverAt(lastArrival, data, 'delivered')
      if (this.#random() < 0.2) deliverAt(lastArrival + this.#delay(2_000), data, 'repeated')
    }
  }
}

class SimulatedSocket {
  static readonly OPEN = 1
  readyState = 0
  onopen: (() => void) | null = null
  onmessage: ((event: { data: ArrayBufferLike }) => void) | null = null
  onclose: ((event: { code: number }) => void) | null = null
  transmit: (data: Uint8Array) => void = () => {}
  hangUp: () => void = () => {}

  send(data: Uint8Array): void {
    this.transmit(data)
  }

  close(): void {
    this.readyState = 3
    this.hangUp()
  }

  end(code: number): void {
    if (this.readyState === 3) return
    this.readyState = 3
    this.onclose?.({ code })
  }
}
