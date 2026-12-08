'use client';

import { Component, Fragment, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { SettingsSectionCard } from '@/components/settings/SettingsSectionCard';
import { SettingsTabShell } from '@/components/settings/SettingsTabShell';

export interface SettingsTabErrorBoundaryProps {
  resetKey?: string;
  errorMessage: string;
  retryLabel: string;
  children: ReactNode;
}

interface SettingsTabErrorBoundaryState {
  hasError: boolean;
  retryNonce: number;
}

export class SettingsTabErrorBoundary extends Component<
  SettingsTabErrorBoundaryProps,
  SettingsTabErrorBoundaryState
> {
  state: SettingsTabErrorBoundaryState = { hasError: false, retryNonce: 0 };

  static getDerivedStateFromError(): Partial<SettingsTabErrorBoundaryState> {
    return { hasError: true };
  }

  componentDidUpdate(prevProps: SettingsTabErrorBoundaryProps) {
    if (
      this.state.hasError &&
      this.props.resetKey !== undefined &&
      prevProps.resetKey !== this.props.resetKey
    ) {
      this.setState({ hasError: false });
    }
  }

  private handleRetry = () => {
    this.setState((prev) => ({ hasError: false, retryNonce: prev.retryNonce + 1 }));
  };

  render() {
    if (this.state.hasError) {
      return (
        <SettingsTabShell>
          <SettingsSectionCard role="alert" data-testid="settings-tab-error" className="space-y-4">
            <p className="text-sm font-medium text-foreground">{this.props.errorMessage}</p>
            <Button type="button" variant="outline" size="sm" onClick={this.handleRetry}>
              {this.props.retryLabel}
            </Button>
          </SettingsSectionCard>
        </SettingsTabShell>
      );
    }
    return <Fragment key={this.state.retryNonce}>{this.props.children}</Fragment>;
  }
}
