/** The person's last prompt here (ms epoch), and the drawings delivered, which Read opens unasked. */
export type Drawings = { activeAt: number; paths: readonly string[] }

declare module 'claude-code' {
  interface PluginState {
    fxpilot: {
      drawings: Drawings
    }
  }
}
