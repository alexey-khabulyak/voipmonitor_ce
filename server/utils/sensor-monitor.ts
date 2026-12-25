import { createSensorMonitor, createStatusFeed } from './sensor-status'

export const checkSensors=createSensorMonitor(()=>readRegistry(),async(sensor,command)=>{
  const endpoint=managerEndpoint(sensor)
  return command==='stats' ? managerMetrics(endpoint) : managerText(endpoint,command)
})
export const subscribeSensors=createStatusFeed(checkSensors)
