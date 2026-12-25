import { CircleAlert } from 'lucide-react'
import { tr } from '../../../src/shared/i18n'

/** 목록 읽기가 실패했을 때. 지난 목록은 그대로 두고 위에 알린다. */
export function ErrorNotice(props: { message: string | undefined }) {
  if (!props.message) return null
  return (
    <div className="notice" role="alert">
      <CircleAlert size={15} aria-hidden />
      <div>
        <div>{tr('목록을 다시 읽지 못했습니다. 지난 목록을 보이고 있습니다.', "Couldn't refresh the list. Showing the last one.")}</div>
        <div className="mono">{props.message}</div>
      </div>
    </div>
  )
}

/** 볼륨·네트워크·이미지 목록의 한 줄(이름, 아래 줄의 설명, 오른쪽 동작). */
export function SimpleRow(props: {
  title: string
  sub: React.ReactNode
  badges?: React.ReactNode
  actions: React.ReactNode
  onOpen?: () => void
  tooltip?: string
}) {
  return (
    <div
      className="row"
      role="listitem"
      tabIndex={0}
      title={props.tooltip ?? props.title}
      onClick={props.onOpen}
      onKeyDown={(e) => {
        if (e.target === e.currentTarget && e.key === 'Enter') props.onOpen?.()
      }}
    >
      <div className="row-main">
        <div className="row-line">
          <span className="row-name ellipsis">{props.title}</span>
          {props.badges}
        </div>
        <div className="row-line sub">{props.sub}</div>
      </div>
      <span className="row-actions">{props.actions}</span>
    </div>
  )
}
