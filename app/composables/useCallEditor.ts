const editorKey: InjectionKey<Set<()=>boolean>> = Symbol('call-editors')

export function provideCallEditors() {
  const editors=shallowReactive(new Set<()=>boolean>())
  provide(editorKey,editors)
  return computed(()=>[...editors].some(active=>active()))
}

export function useCallEditor(active:()=>boolean) {
  const editors=inject(editorKey,null)
  if(!editors) return
  editors.add(active)
  onBeforeUnmount(()=>editors.delete(active))
}
