// Memória de JavaScript, que o Lua não vê.
globalThis.guardado = Array.from({ length: 40000 }, (_, i) => ({ i, nome: `item ${i}` }))
