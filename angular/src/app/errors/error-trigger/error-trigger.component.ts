import {ChangeDetectorRef, Component} from '@angular/core';
import {firstValueFrom} from 'rxjs';
import {ErrorTriggerService} from '../error-trigger.service';

@Component({
  selector: 'app-error-trigger',
  standalone: false,
  templateUrl: './error-trigger.component.html'
})
export class ErrorTriggerComponent {

  triggered = false;
  sending = false;
  errorMessage: string = null;

  constructor(
    private errorTriggerService: ErrorTriggerService,
    private cdr: ChangeDetectorRef
  ) {}

  async triggerError(): Promise<void> {
    this.triggered = false;
    this.errorMessage = null;
    this.sending = true;
    try {
      await firstValueFrom(this.errorTriggerService.triggerError());
      this.triggered = true;
    } catch (err: any) {
      this.errorMessage = typeof err === 'string' ? err : (err?.message ?? 'An error occurred');
    } finally {
      this.sending = false;
      this.cdr.detectChanges();
    }
  }
}
