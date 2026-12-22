import {NgModule} from '@angular/core';
import {RouterModule, Routes} from '@angular/router';
import {ErrorTriggerComponent} from './error-trigger/error-trigger.component';

const errorRoutes: Routes = [
  {path: 'error-trigger', component: ErrorTriggerComponent}
];

@NgModule({
  imports: [RouterModule.forChild(errorRoutes)],
  exports: [RouterModule]
})
export class ErrorsRoutingModule {
}
