import { useEffect, useRef, type ReactNode } from 'react'
import { X } from 'lucide-react'

interface ModalProps {
  heading: string
  children: ReactNode
  onClose: () => void
}

export function Modal({ heading, children, onClose }: ModalProps) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return (
    <dialog ref={ref} className="modal" aria-labelledby="modal-heading" onCancel={onClose}
      onClick={e => { if (e.target === e.currentTarget) onClose() }}>
      <div className="modal-inner">
        <div className="modal-heading">
          <h2 id="modal-heading">{heading}</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Закрыть"><X size={20} /></button>
        </div>
        {children}
      </div>
    </dialog>
  )
}
