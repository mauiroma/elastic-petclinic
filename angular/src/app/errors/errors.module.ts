import {NgModule} from '@angular/core';
import {CommonModule} from '@angular/common';
import {ErrorsRoutingModule} from './errors-routing.module';
import {ErrorTriggerComponent} from './error-trigger/error-trigger.component';
import {ErrorTriggerService} from './error-trigger.service';

@NgModule({
  imports: [
    CommonModule,
    ErrorsRoutingModule
  ],
  declarations: [
    ErrorTriggerComponent
  ],
  providers: [ErrorTriggerService]
})
export class ErrorsModule {
}
