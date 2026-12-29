import React from 'react';
import { getIconComponent } from '../utils/iconMapping';

type IconProps = {
  name: string;
  size?: number;
  className?: string;
  color?: string;
  strokeWidth?: number;
  'aria-hidden'?: boolean;
  title?: string;
};

export const Icon: React.FC<IconProps> = ({
  name,
  size = 16,
  className = '',
  color,
  strokeWidth = 2,
  ...rest
}) => {
  const LucideIcon = getIconComponent(name as any);
  return (
    <span
      className={`ls-icon ${className}`}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        lineHeight: 1,
      }}
    >
      {/* SVG scales crisply on HiDPI; enforce precise rendering */}
      <LucideIcon
        size={size}
        color={color}
        strokeWidth={strokeWidth}
        style={{ shapeRendering: 'geometricPrecision' }}
        {...rest}
      />
    </span>
  );
};

