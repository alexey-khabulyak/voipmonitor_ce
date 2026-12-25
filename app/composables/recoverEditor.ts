// Fetch the current revision without reinitializing the form or replaying a write.
export async function recoverEditor<T>(t:(key:string)=>string,read:()=>Promise<T>,
  compare:(latest:T)=>{key:unknown,original:unknown,currentRow:unknown,apply:()=>void},ask:(message:string)=>boolean=message=>window.confirm(message)) {
  try {
    const {key,original,currentRow,apply}=compare(await read())
    if(key && !currentRow) return 'Запись удалена. Черновик остался в форме.'
    if(key && JSON.stringify(original)!==JSON.stringify(currentRow) && !ask(t('Эта запись изменилась в другой вкладке. Сохранить черновик в форме для повторной записи поверх новой версии?')))
      return 'Справочник изменён. Обновите список и повторите.'
    apply()
    return 'Список обновлён. Черновик остался в форме. Проверьте его и повторите сохранение.'
  } catch { return 'Не удалось обновить список. Черновик остался в форме.' }
}
