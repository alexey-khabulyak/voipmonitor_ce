// Native GUI metric selector 0 = call aggregate, 1 = caller, 2 = called.
// Selector 3 requires a separate RTP IP predicate.
export function rtpColumn(column:string,side:unknown) {
  if(side==null || side===0) return column
  if(side!==1 && side!==2) throw new RangeError('Unsupported RTP side')
  return (side===1?'a_':'b_')+(column==='jitter_mult10'?'avgjitter_mult10':column)
}
export const rtpSideColumns=['a_mos_min_mult10','b_mos_min_mult10','a_packet_loss_perc_mult1000','b_packet_loss_perc_mult1000','a_avgjitter_mult10','b_avgjitter_mult10']
