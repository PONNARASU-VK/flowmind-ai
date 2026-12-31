import { memo } from 'react'

// A tilted ring of ellipses, with a different twist for each workspace or project.
export default memo(function Wire({ index = 0 }) {
  const style = index % 4
  return (
    <svg
      className="wire"
      viewBox="-112 -107 224 214"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
    >
      <g transform={'rotate(' + [-33, 22, -19, 46][style] + ')'}>
        {Array.from({ length: 64 }, (_, i) => {
          const angle = (i * Math.PI) / 32
          const twist = Math.sin(angle * (style === 2 ? 3 : 2) + style)
          const x = (53 + twist * 6) * Math.cos(angle)
          const y = (style === 1 ? 28 : 45) * Math.sin(angle) + twist * (style === 2 ? 18 : 10)
          const tilt = (angle * 180) / Math.PI + twist * 32
          return (
            <ellipse
              key={i}
              cx={x}
              cy={y}
              rx={35 + twist * 6}
              ry={style === 3 ? 36 : 19 + twist * 8}
              transform={'rotate(' + tilt + ' ' + x + ' ' + y + ')'}
              opacity={0.4 + Math.sin(angle) * 0.18}
              strokeWidth="0.9"
            />
          )
        })}
      </g>
    </svg>
  )
})
