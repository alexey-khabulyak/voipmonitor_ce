process.env.NITRO_HOST ||= '0.0.0.0'
process.env.NITRO_PORT = '3100'
await import('../.output/server/index.mjs')
