import {NgModule} from '@angular/core';
import {RouterModule, Routes} from '@angular/router';
import {ChaosComponent} from './chaos-page/chaos.component';

const chaosRoutes: Routes = [
  {path: 'chaos', component: ChaosComponent}
];

@NgModule({
  imports: [RouterModule.forChild(chaosRoutes)],
  exports: [RouterModule]
})
export class ChaosRoutingModule {
}
