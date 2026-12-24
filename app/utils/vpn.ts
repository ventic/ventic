/**
 * Tying the torrent engine to one network interface — a VPN's — so that when the
 * VPN drops, downloading and seeding stop instead of carrying on from the real
 * address, and sending it through a SOCKS5 proxy. All of it is
 * src-tauri/src/vpn.rs and proxy.rs; these are their commands.
 */
import { invoke } from '@tauri-apps/api/core'

export interface EngineInterface {
  name: string
  addresses: string[]
}

export interface EngineInterfaces {
  /** What the engine is bound to, `null` for any connection. */
  bound: string | null
  /** What is up right now. A tunnel that has dropped isn't in here. */
  available: EngineInterface[]
}

/** `null` where the engine can't be bound — Windows, Android, a browser. */
export async function engineInterfaces(): Promise<EngineInterfaces | null> {
  return await invoke<EngineInterfaces | null>('engine_interfaces').catch(() => null)
}

/** Bind the engine to `name`, or to any connection. It restarts within seconds. */
export async function bindEngine(name: string | null): Promise<void> {
  await invoke('set_engine_interface', { name })
}

export interface EngineProxy {
  /** `host:port`, or a whole `socks5://` URL on the way in. */
  address: string
  username: string
  password: string
}

/** `null` with none set, `undefined` where there is no engine to set one on. */
export async function engineProxy(): Promise<EngineProxy | null | undefined> {
  return await invoke<EngineProxy | null>('engine_proxy').catch(() => undefined)
}

/**
 * Send torrents through it, or with `null` directly again. The engine restarts
 * within seconds. Throws `address`, `scheme` or `login` for one it can't read,
 * and the system's own words where it couldn't be saved.
 */
export async function setEngineProxy(proxy: EngineProxy | null): Promise<void> {
  await invoke('set_engine_proxy', { proxy })
}

/** Whether it answers: '' when it does, or which way it doesn't. */
export async function checkEngineProxy(): Promise<string> {
  return await invoke('check_engine_proxy').then(() => '', String)
}
