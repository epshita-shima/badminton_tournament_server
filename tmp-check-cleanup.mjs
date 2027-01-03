import 'dotenv/config'
import mongoose from 'mongoose'

await mongoose.connect(process.env.MONGODB_URI)
const leftovers = await mongoose.connection.collection('tournaments').find({ name: /^Scoring Repro / }).project({ name: 1 }).toArray()
console.log(JSON.stringify({ leftoverCount: leftovers.length, names: leftovers.map((row) => row.name) }))
await mongoose.disconnect()
