export default defineNuxtPlugin(() => {
  const inIframe = window.parent !== window

  // When served from the dev server directly (not in iframe), auto-connect to same origin
  if (!inIframe && !standaloneUrl.value) {
    standaloneUrl.value = window.location.origin
  }

  // base, path and query are wired into layer state by the connection itself.
  useDevtoolsConnection()
})
