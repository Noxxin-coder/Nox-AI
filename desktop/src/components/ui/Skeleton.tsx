import React from 'react';

export interface SkeletonProps extends React.HTMLAttributes<HTMLDivElement> {
  width?: string | number;
  height?: string | number;
  radius?: string;
}

export function Skeleton({
  width = '100%',
  height = 14,
  radius = 'var(--radius-sm)',
  className,
  style,
  ...props
}: SkeletonProps): React.ReactElement {
  return (
    <div
      className="skeleton"
      style={{
        width: typeof width === 'number' ? `${width}px` : width,
        height: typeof height === 'number' ? `${height}px` : height,
        borderRadius: radius,
        ...style,
      }}
      {...props}
    />
  );
}
