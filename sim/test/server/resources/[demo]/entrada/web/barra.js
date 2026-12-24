cidade.textContent = `${nuiHandoverData.cidade} ${nuiHandoverData.quem}`
addEventListener('message', ({ data }) => {
  if (data.eventName === 'loadProgress') parte.textContent = data.loadFraction
  if (data.aviso) aviso.textContent = data.aviso
})
